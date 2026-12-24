// The app's control icons: tabs, back, close, disclosure, search, new, send, and
// the session's mode, options and context chips. Lucide
// line icons at one stroke weight. Glyphs that are machine text (✓ ✕ ⌂ ☁ ⎇ in
// rows, pills and empty states) stay mono text, per DESIGN.md.

import type { LucideIcon } from "lucide-react-native";

export {
  Archive,
  ArrowUp,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsUpDown,
  CircleAlert,
  CircleCheckBig,
  Copy,
  Ellipsis,
  Eye,
  FileDiff,
  FileText,
  Folder,
  Gauge,
  GitBranch,
  GitBranchPlus,
  GitFork,
  GitMerge,
  GitPullRequest,
  Image,
  Laptop,
  Layers,
  ListChecks,
  Lock,
  MessagesSquare,
  Paperclip,
  Plus,
  RotateCcw,
  RotateCw,
  ScanLine,
  Search,
  Shield,
  ShieldOff,
  Square,
  SquareTerminal,
  X,
  Zap,
} from "lucide-react-native";

/** An icon at the app's stroke weight; the stroke stays 1.75pt at any size. */
export function Icon({ icon: Glyph, color, size = 20 }: { icon: LucideIcon; color: string; size?: number }) {
  return <Glyph color={color} size={size} strokeWidth={1.75} absoluteStrokeWidth />;
}
