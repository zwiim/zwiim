use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::process::Command;

use windows_sys::Win32::Foundation::{GetLastError, ERROR_INVALID_PARAMETER, STILL_ACTIVE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, OpenProcess, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
};

use super::State;

fn open(pid: u32, rights: u32) -> Option<OwnedHandle> {
    // SAFETY: the handle is checked, and owned from here on.
    unsafe {
        let handle = OpenProcess(rights, 0, pid);
        (!handle.is_null()).then(|| OwnedHandle::from_raw_handle(handle))
    }
}

pub fn state(pid: u32) -> State {
    let Some(process) = open(pid, PROCESS_QUERY_LIMITED_INFORMATION) else {
        // SAFETY: reads this thread's last error, set by `OpenProcess`.
        return match unsafe { GetLastError() } {
            ERROR_INVALID_PARAMETER => State::Gone,
            _ => State::Unknown,
        };
    };
    let mut code = 0;
    // SAFETY: a live handle and a place for the answer.
    if unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut code) } == 0 {
        return State::Unknown;
    }
    match code == STILL_ACTIVE as u32 {
        true => State::Running,
        false => State::Gone,
    }
}

pub fn hide_window(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

pub fn detach(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
}

/// A job object holding the child; what the child starts joins by itself. The
/// system ends the job if this process goes away first.
#[derive(Debug)]
pub struct Tree(OwnedHandle);

impl Tree {
    pub fn prepare(_command: &mut Command) {}

    pub fn of(pid: u32) -> Option<Self> {
        let process = open(pid, PROCESS_SET_QUOTA | PROCESS_TERMINATE)?;
        // SAFETY: the handle is checked, and owned from here on.
        let job = unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            OwnedHandle::from_raw_handle(job)
        };
        let tree = Self(job);
        // SAFETY: two live handles.
        let joined = tree.limit(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
            && unsafe {
                AssignProcessToJobObject(tree.0.as_raw_handle(), process.as_raw_handle()) != 0
            };
        joined.then_some(tree)
    }

    fn limit(&self, flags: u32) -> bool {
        // SAFETY: plain data, for which zero is "no limit".
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = flags;
        // SAFETY: a live handle, and the type and size this class asks for.
        unsafe {
            SetInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                size_of_val(&info) as u32,
            ) != 0
        }
    }

    pub fn kill(self) {
        // SAFETY: a live handle.
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }

    pub fn release(self) {
        // Closing the handle would end them otherwise.
        self.limit(0);
    }
}
