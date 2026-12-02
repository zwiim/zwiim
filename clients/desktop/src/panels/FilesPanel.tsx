// The Files tab and the file viewer, from where the rest of the app imports them.

export { FilesPanel } from "./files/FileList";
export { FileView } from "./files/FileViewer";
export {
  carryChanges,
  FileText,
  lineColorer,
  lineEnding,
  textChange,
  typesInPlace,
  useSettled,
  type LineChanges,
} from "./files/FileText";
export { fileIcon } from "@/components/FileIcon";
