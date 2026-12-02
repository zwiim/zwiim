// Reaching what lives behind the sidebar's account menu, and a stand-in shell drawer.
import { createElement, Fragment } from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { useDrawer } from "@/components/ui/drawer";

/** Open the account menu at the foot of the sidebar. */
export function openMenu() {
  fireEvent.click(screen.getByTitle("Account and settings"));
  return within(screen.getByRole("menu", { name: "Account and settings" }));
}

export function closeMenu() {
  fireEvent.keyDown(window, { key: "Escape" });
}

/** Open settings from the account menu at one section. */
export function openSettings(section: string) {
  fireEvent.click(openMenu().getByRole("menuitem", { name: /^Settings/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Settings" }));
  fireEvent.click(within(dialog.getByRole("navigation", { name: "Settings sections" })).getByText(section));
  return dialog;
}

/** The Workspaces `+`: "Add" for its menu, "Add workspace" where it opens a folder at once. */
export const addButton = () => screen.getByTitle(/^Add( workspace)?$/) as HTMLButtonElement;

/** Pick a folder from the Workspaces `+`: through its menu when the Host can clone, else at once. */
export function openProject() {
  fireEvent.click(addButton());
  const menu = screen.queryByRole("menu", { name: "Add" });
  if (menu) fireEvent.click(within(menu).getByRole("menuitem", { name: "Open project" }));
}

/** A column as the shell renders it as a drawer (under 1100px), with a button inside. */
export function ShellDrawer({ open, side = "left" }: { open: boolean; side?: "left" | "right" }) {
  const d = useDrawer({ open, enabled: true, side, width: 240, label: "Sidebar", onClose: () => {} });
  return createElement(
    Fragment,
    null,
    d.scrim,
    createElement("aside", { ref: d.ref, ...d.props }, createElement("button", null, "Inside")),
  );
}

/** A settings row by its setting id, as deep links and search find it. */
export function settingRow(id: string) {
  const el = document.querySelector<HTMLElement>(`[data-setting-id="${id}"]`);
  if (!el) throw new Error(`no settings row "${id}"`);
  return within(el);
}

/** Whether a switch (role=switch) is on. */
export const on = (el: Element) => el.getAttribute("aria-checked") === "true";
