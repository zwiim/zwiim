//! What every adapter must do, and what Windows does besides.

use super::*;

#[test]
fn a_resolved_folder_has_one_plain_spelling() {
    let dir = tempfile::tempdir().unwrap();
    let inner = dir.path().join("Inner");
    std::fs::create_dir(&inner).unwrap();
    let resolved = resolve(&inner).unwrap();
    assert!(resolved.is_absolute() && resolved.is_dir());
    assert!(!resolved.to_str().unwrap().starts_with(r"\\?\"));
    assert_eq!(resolve(inner.join("..").join("Inner")).unwrap(), resolved);
    assert!(resolve(dir.path().join("missing")).is_err());
}

#[test]
fn a_folder_contains_itself_and_what_is_in_it_only() {
    let dir = Path::new("/work/app");
    assert!(contains(dir, dir));
    assert!(contains(dir, Path::new("/work/app/src")));
    assert!(!contains(dir, Path::new("/work/application")));
    assert!(!contains(dir, Path::new("/work")));
    assert!(same(dir, Path::new("/work/app/")));
    assert!(!same(dir, Path::new("/work/app/src")));
}

#[test]
fn a_leading_tilde_is_the_home_folder() {
    let home = home().unwrap();
    assert_eq!(expand_home("~"), home);
    assert_eq!(expand_home("~/a/b"), home.join("a/b"));
    assert_eq!(expand_home("~//a"), home.join("a"));
    assert_eq!(expand_home("~other/a"), Path::new("~other/a"));
    assert_eq!(expand_home("/a/~"), Path::new("/a/~"));
}

#[test]
fn an_ordinary_name_is_kept() {
    for name in [
        "report.pdf",
        ".env",
        "a b (1).txt",
        "consul",
        "com10",
        "ü.md",
    ] {
        assert_eq!(storable_name(name), name);
    }
}

#[cfg(unix)]
#[test]
fn a_backslash_is_part_of_a_name() {
    assert_eq!(with_slashes(r"a\b/c"), r"a\b/c");
    assert_eq!(storable_name(r"a\b:c"), r"a\b:c");
    assert!(!same(Path::new("/A"), Path::new("/a")));
}

#[cfg(windows)]
#[test]
fn letter_case_and_slashes_do_not_tell_folders_apart() {
    let dir = tempfile::tempdir().unwrap();
    let inner = dir.path().join("Inner");
    std::fs::create_dir(&inner).unwrap();
    let shouted = inner.to_str().unwrap().to_uppercase().replace('\\', "/");
    assert_eq!(resolve(shouted).unwrap(), resolve(&inner).unwrap());

    assert!(same(Path::new(r"C:\Repo"), Path::new("c:/repo")));
    assert!(same(Path::new(r"\\?\C:\Repo"), Path::new(r"C:\repo")));
    assert!(contains(
        Path::new(r"C:\Repo"),
        Path::new(r"\\?\c:\repo\src")
    ));
    assert_eq!(with_slashes(r"src\main.rs"), "src/main.rs");
}

#[cfg(windows)]
#[test]
fn the_full_form_goes_where_another_can_say_the_same() {
    let plain = |path: &str| {
        plain(PathBuf::from(path))
            .into_os_string()
            .into_string()
            .unwrap()
    };
    assert_eq!(plain(r"\\?\C:\Users\a b"), r"C:\Users\a b");
    assert_eq!(plain(r"\\?\C:\"), r"C:\");
    assert_eq!(plain(r"\\?\UNC\srv\share\a"), r"\\srv\share\a");
    assert_eq!(plain(r"C:\Users"), r"C:\Users");
    let volume = r"\\?\Volume{7b2f1c40-0000-0000-0000-100000000000}\a";
    assert_eq!(plain(volume), volume);
    assert_eq!(plain(r"\\?\C:\a\nul"), r"\\?\C:\a\nul");
    let long = format!(r"\\?\C:\{}", "a\\".repeat(200) + "b");
    assert_eq!(plain(&long), long);
}

#[cfg(windows)]
#[test]
fn a_name_windows_refuses_is_made_one_it_takes() {
    assert_eq!(storable_name("a:b.png"), "a_b.png");
    assert_eq!(storable_name("what?. "), "what_");
    assert_eq!(storable_name("con.txt"), "_con.txt");
    assert_eq!(storable_name("AUX"), "_AUX");
    assert_eq!(storable_name(".."), "_");
}
