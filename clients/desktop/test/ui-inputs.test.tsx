import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

afterEach(cleanup);

describe("Input and Textarea", () => {
  it("marks an invalid input for assistive tech", () => {
    render(<Input aria-label="Name" invalid />);
    const input = screen.getByLabelText("Name");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.hasAttribute("invalid")).toBe(false);
    expect(input.className).toContain("border-destructive");
  });

  it("leaves a valid input unmarked and passes native props and ref through", () => {
    let node: HTMLInputElement | null = null;
    render(<Input aria-label="Name" placeholder="Ada" ref={(n) => void (node = n)} />);
    const input = screen.getByLabelText("Name");
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    expect(input.getAttribute("placeholder")).toBe("Ada");
    expect(node).toBe(input);
  });

  it("gives a textarea at least three rows and the invalid mark", () => {
    const { rerender } = render(<Textarea aria-label="Note" invalid />);
    const area = screen.getByLabelText("Note");
    expect(area.getAttribute("rows")).toBe("3");
    expect(area.getAttribute("aria-invalid")).toBe("true");
    rerender(<Textarea aria-label="Note" rows={1} />);
    expect(screen.getByLabelText("Note").getAttribute("rows")).toBe("3");
    rerender(<Textarea aria-label="Note" rows={6} />);
    expect(screen.getByLabelText("Note").getAttribute("rows")).toBe("6");
  });
});

describe("Switch", () => {
  function Harness({ onChange = () => {} }: { onChange?(on: boolean): void }) {
    const [on, setOn] = useState(false);
    return (
      <Switch
        label="Notifications"
        checked={on}
        onChange={(v) => {
          onChange(v);
          setOn(v);
        }}
      />
    );
  }

  it("toggles a switch with click, Space and Enter and reports aria-checked", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const sw = screen.getByRole("switch", { name: "Notifications" });
    expect(sw.tagName).toBe("BUTTON");
    expect(sw.getAttribute("type")).toBe("button");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(onChange).toHaveBeenLastCalledWith(true);
    // A native button turns Space and Enter into a click; it adds no key handling of its own.
    fireEvent.keyDown(sw, { key: " " });
    fireEvent.keyUp(sw, { key: " " });
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.keyDown(sw, { key: "Enter" });
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("never toggles while disabled", () => {
    const onChange = vi.fn();
    render(<Switch label="Locked" checked={false} onChange={onChange} disabled />);
    const sw = screen.getByRole("switch", { name: "Locked" });
    fireEvent.click(sw);
    expect((sw as HTMLButtonElement).disabled).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("draws the off track in the control-off color and the on track in brand", () => {
    const { rerender } = render(<Switch label="Sound" checked={false} onChange={() => {}} />);
    expect(screen.getByRole("switch").className).toContain("bg-control-off");
    expect(screen.getByRole("switch").className).not.toContain("bg-brand");
    rerender(<Switch label="Sound" checked onChange={() => {}} />);
    expect(screen.getByRole("switch").className).toContain("bg-brand");
    expect(screen.getByRole("switch").className).not.toContain("bg-control-off");
  });

  it("moves the thumb with a named 150ms transition", () => {
    const { container } = render(<Switch label="Sound" checked onChange={() => {}} />);
    const thumb = container.querySelector("button span") as HTMLElement;
    expect(thumb.className).toContain("duration-150");
    expect(thumb.className).toContain("translate-x-4");
    expect(thumb.className).not.toContain("transition-all");
  });
});

describe("SegmentedControl", () => {
  const options = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta", disabled: true, reason: "Needs a newer Host" },
    { value: "c", label: "Gamma" },
  ];
  function Harness({
    initial = "a",
    onChange = () => {},
  }: {
    initial?: string;
    onChange?(v: string): void;
  }) {
    const [value, setValue] = useState(initial);
    return (
      <SegmentedControl
        label="Letter"
        value={value}
        options={options}
        onChange={(v) => {
          onChange(v);
          setValue(v);
        }}
      />
    );
  }
  const radio = (name: string) => screen.getByRole("radio", { name: new RegExp(`^${name}`) });

  it("is a named radiogroup of radios with the chosen one checked", () => {
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "Letter" })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(radio("Alpha").getAttribute("aria-checked")).toBe("true");
    expect(radio("Gamma").getAttribute("aria-checked")).toBe("false");
  });

  it("moves a segmented choice with arrows, skipping disabled options, wrapping", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    radio("Alpha").focus();
    fireEvent.keyDown(radio("Alpha"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("c");
    expect(document.activeElement).toBe(radio("Gamma"));
    expect(radio("Gamma").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(radio("Gamma"), { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("a");
    expect(document.activeElement).toBe(radio("Alpha"));
    fireEvent.keyDown(radio("Alpha"), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("c");
    fireEvent.keyDown(radio("Gamma"), { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith("a");
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it("jumps to the first and last enabled option with Home and End", () => {
    const onChange = vi.fn();
    render(<Harness initial="c" onChange={onChange} />);
    fireEvent.keyDown(radio("Gamma"), { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("a");
    fireEvent.keyDown(radio("Alpha"), { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("c");
  });

  it("keeps only the chosen segment in the tab order", () => {
    render(<Harness initial="c" />);
    expect(radio("Alpha").getAttribute("tabindex")).toBe("-1");
    expect(radio("Beta").getAttribute("tabindex")).toBe("-1");
    expect(radio("Gamma").getAttribute("tabindex")).toBe("0");
  });

  it("puts the first enabled segment in the tab order when the value matches none", () => {
    render(<Harness initial="zzz" />);
    expect(radio("Alpha").getAttribute("tabindex")).toBe("0");
    expect(radio("Gamma").getAttribute("tabindex")).toBe("-1");
  });

  it("does nothing when a disabled segment is clicked", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const beta = radio("Beta");
    expect(beta.getAttribute("aria-disabled")).toBe("true");
    expect(beta.hasAttribute("disabled")).toBe(false);
    fireEvent.click(beta);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("states the reason for a disabled segment to assistive tech without hover", () => {
    render(<Harness />);
    const beta = radio("Beta");
    const ids = beta.getAttribute("aria-describedby")!.split(" ");
    const text = ids.map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(text).toContain("Needs a newer Host");
    expect(beta.textContent).not.toContain("Needs a newer Host");
  });

  it("counts what waits on the person in a badge that is read as such, and shows none at 0", () => {
    const options = [
      { value: "a", label: "Alpha" },
      { value: "c", label: "Gamma", badge: 2 },
      { value: "d", label: "Delta", badge: 0 },
    ];
    render(<SegmentedControl label="Letter" value="a" options={options} onChange={() => {}} />);
    expect(radio("Gamma").textContent).toBe("Gamma2, 2 waiting on you");
    expect(screen.getByRole("radio", { name: "Gamma, 2 waiting on you" })).toBeTruthy();
    expect(radio("Delta").textContent).toBe("Delta");
  });

  it("passes an option's own props to its button, for a drop target", () => {
    const onDrop = vi.fn();
    render(
      <SegmentedControl
        label="Letter"
        value="a"
        options={[
          { value: "a", label: "Alpha", optionProps: { onDrop, className: "drop-here" } },
          { value: "c", label: "Gamma" },
        ]}
        onChange={() => {}}
      />,
    );
    fireEvent.drop(radio("Alpha"));
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(radio("Alpha").className).toContain("drop-here");
    expect(radio("Gamma").className).not.toContain("drop-here");
    // Arrow keys and the chosen mark are still the control's own.
    expect(radio("Alpha").getAttribute("role")).toBe("radio");
  });

  describe("tooltip", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("explains a disabled segment in a tooltip", () => {
      render(<Harness />);
      fireEvent.pointerEnter(radio("Beta").parentElement!);
      act(() => void vi.advanceTimersByTime(500));
      expect(screen.getByRole("tooltip").textContent).toBe("Needs a newer Host");
    });
  });
});

describe("Select", () => {
  it("changes a select through the native control", () => {
    const onChange = vi.fn();
    render(
      <Select
        label="Theme"
        value="light"
        options={[
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        onChange={onChange}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Theme" }) as HTMLSelectElement;
    expect(select.value).toBe("light");
    expect(select.tagName).toBe("SELECT");
    fireEvent.change(select, { target: { value: "dark" } });
    expect(onChange).toHaveBeenCalledWith("dark");
  });

  it("hides the decorative chevron from the platform and from pointers", () => {
    const { container } = render(
      <Select label="Theme" value="a" options={[{ value: "a", label: "A" }]} onChange={() => {}} disabled />,
    );
    const chevron = container.querySelector("svg")!;
    expect(chevron.getAttribute("aria-hidden")).toBe("true");
    expect(chevron.getAttribute("class")).toContain("pointer-events-none");
    expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(true);
  });
});

describe("cn", () => {
  it("keeps a custom type size next to a text color", () => {
    expect(cn("text-ui", "text-foreground")).toBe("text-ui text-foreground");
    expect(cn("text-2xs", "text-muted-foreground")).toBe("text-2xs text-muted-foreground");
  });

  it("lets a later type size replace an earlier one", () => {
    expect(cn("text-ui", "text-sm")).toBe("text-sm");
    expect(cn("text-sm", "text-body")).toBe("text-body");
  });

  it("lets a later radius replace an earlier one", () => {
    expect(cn("rounded-control", "rounded-card")).toBe("rounded-card");
    expect(cn("rounded-md", "rounded-chip")).toBe("rounded-chip");
  });
});

describe("SegmentedControl type size", () => {
  it("keeps the 13px size on both the chosen and the other segments", () => {
    render(
      <SegmentedControl
        label="Letter"
        value="a"
        options={[
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta" },
        ]}
        onChange={() => {}}
      />,
    );
    for (const r of screen.getAllByRole("radio")) expect(r.className).toContain("text-ui");
  });

  it("keeps the 13px size on an input marked invalid with a text color", () => {
    render(<Input aria-label="Name" className="text-foreground" />);
    expect(screen.getByLabelText("Name").className).toContain("text-ui");
  });
});
