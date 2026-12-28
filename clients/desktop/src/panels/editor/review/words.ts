// What the review says, in one place for the rows, the bar and the list.

export const changeName = (k: number, of: number) => `Change ${k + 1} of ${of}`;
export const NOTHING_LEFT = "Nothing left to review";
export const PUT_BACK = "Put it back";
export const TO_REVIEW = "To review";
export const ALL_CHANGES = "All changes";
export const YOURS = "Your own edits are in among the agent's here.";
export const SAVE_FIRST = "Save or revert your typing first";
export const NOT_CONNECTED = "Not connected";
export const ASK_WHY = "Ask why";
/** What Ask why sends, over the lines it is about. */
export const ASK_WHY_MESSAGE = "Why did you make this change? Say it with `explain_changes`, so it shows beside the change.";
export const ASKED_WHY = "Asked why";
export const TELL_WHY = "Tell the agent why";
export const BEFORE_LAST_EDIT = "Before the last edit:";
export const TESTS_TOO = "Tests to review too:";
export const NO_TESTS = "No test file is to review with it.";

/** A file of tests, by its name or its folder. */
export const isTest = (path: string) => /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec|tests)\.\w+$|(^|\/)test_[^/]*$/i.test(path);
