// The shadcn parts copied into components/ui work as their libraries promise.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from "@/components/ui/carousel";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

afterEach(cleanup);

describe("UI kit", () => {
  it("opens an accordion item on click", () => {
    render(
      <Accordion type="single" collapsible>
        <AccordionItem value="a">
          <AccordionTrigger>Question</AccordionTrigger>
          <AccordionContent>Answer</AccordionContent>
        </AccordionItem>
      </Accordion>,
    );
    // Kept mounted so it can ease shut; closed is hidden from everyone.
    const body = () => screen.getByText("Answer").closest("[data-slot=accordion-content]")!;
    expect(body().getAttribute("data-state")).toBe("closed");
    fireEvent.click(screen.getByRole("button", { name: "Question" }));
    expect(body().getAttribute("data-state")).toBe("open");
  });

  it("draws a slider with its value", () => {
    render(<Slider aria-label="Budget" min={0} max={10} value={[4]} onValueChange={() => {}} />);
    expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("4");
  });

  it("switches tabs", () => {
    render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">One</TabsTrigger>
          <TabsTrigger value="b">Two</TabsTrigger>
        </TabsList>
        <TabsContent value="a">First</TabsContent>
        <TabsContent value="b">Second</TabsContent>
      </Tabs>,
    );
    // Radix tabs select on mouse down.
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByText("Second")).toBeTruthy();
  });

  it("gives a carousel previous and next buttons", () => {
    render(
      <Carousel>
        <CarouselContent>
          <CarouselItem>A</CarouselItem>
          <CarouselItem>B</CarouselItem>
        </CarouselContent>
        <CarouselPrevious />
        <CarouselNext />
      </Carousel>,
    );
    expect(screen.getByRole("button", { name: "Next slide" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Previous slide" })).toBeTruthy();
  });
});
