// Shared by the Agent UI tests.
import { fireEvent, screen } from "@testing-library/react";

/** A slider's thumb, keyed along until it reads `target` (Radix moves by keys, not by a value). */
export function setSlider(name: RegExp, target: number) {
  for (let i = 0; i < 1000; i++) {
    const thumb = screen.getByRole("slider", { name });
    const now = Number(thumb.getAttribute("aria-valuenow"));
    if (now === target) return;
    fireEvent.keyDown(thumb, { key: now < target ? "ArrowRight" : "ArrowLeft" });
  }
  throw new Error(`The slider never reached ${target}.`);
}

/** A slider's value now. */
export const sliderValue = (name: RegExp) => screen.getByRole("slider", { name }).getAttribute("aria-valuenow");
