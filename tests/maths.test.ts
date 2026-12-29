import katex from "katex";
import { describe, expect, it } from "vitest";
import { fromTex, looksMaths, pieces, readable, toTex } from "../src/maths";
import { gapRight, readItems } from "../src/study";

describe("marking maths", () => {
  it.each([
    // signs, roots and symbols count
    ["5", "−5"], ["2", "√2"], ["x < 3", "x > 3"], ["x <= 3", "x < 3"], ["x2", "x²"], ["x^3", "x²"], ["3x", "x+3"], ["12", "1.2"], ["±2", "2"], ["2", "±2"], ["a/b", "b/a"], ["x-1", "1-x"],
    // not finished, or not what was asked
    ["3*4", "12"], ["6+6", "12"], ["x^2-1", "(x-1)(x+1)"], ["x+x", "2x"], ["2/4+0", "1/2"],
    // near misses
    ["0.33", "1/3"], ["0.334", "1/3"], ["3.14", "3.14159"], ["1945", "1946"], ["50", "50%"], ["9.8", "9.8 m/s²"], ["HO2", "H₂O"], ["CO3", "CO₂"], ["C", "C#"], ["C#", "C++"], ["C", "C++"], ["World War 1", "World War 2"], ["", "5"], ["=", "5"], ["(", "x"],
  ])("%s is wrong for %s", (typed, want) => expect(gapRight(typed, [want])).toBe(false));
  it.each([
    ["-5", "−5"], ["sqrt(2)", "√2"], ["sqrt 2", "√2"], ["√2", "$\\sqrt{2}$"], ["1.414", "√2"], ["x>3", "x > 3"], ["3 < x", "x > 3"], ["x>=3", "x ≥ 3"],
    ["x^2", "x²"], ["x**2", "x²"], ["x²", "$x^{2}$"], ["0.5", "1/2"], ["1/2", "½"], ["2/4", "1/2"], [".5", "0.5"], ["0.333", "1/3"], ["3,000", "3000"], ["3000", "3,000"], ["2.50", "2.5"],
    ["2x+1", "2x + 1"], ["1+2x", "2x + 1"], ["2*x+1", "2x+1"], ["(x+1)(x-1)", "(x-1)(x+1)"], ["2ba", "2ab"], ["-b/2a", "$\\frac{-b}{2} a$"], ["(-b)/(2a)", "$\\frac{-b}{2a}$"], ["-b/(2a)", "$\\frac{-b}{2a}$"],
    ["x=3", "x = 3"], ["3", "x = 3"], ["x = 3", "3"], ["F=am", "F = ma"], ["mc^2=E", "E = mc²"], ["9.8 m/s^2", "9.8 m/s²"], ["3*10^8", "3×10⁸"], ["3e8", "3 × 10^8"], ["2pi", "2π"], ["pi r^2", "πr²"], ["50%", "50 %"], ["0.5", "50%"],
    ["H2O", "H₂O"], ["h2o", "H₂O"], ["2H2 + O2 -> 2H2O", "2H₂ + O₂ → 2H₂O"], ["c++", "C++"], ["C #", "C#"], ["sin(x)", "sin x"], ["theta", "θ"], ["90 degrees", "90°"], ["(1, 2)", "(1,2)"], ["-1/2", "−½"],
    ["Wrld War 2", "World War 2"], ["March 15 1945", "15 March, 1945"], ["16th", "16th"],
  ])("%s is right for %s", (typed, want) => expect(gapRight(typed, [want])).toBe(true));
});

describe("formulas in text", () => {
  it("finds formulas and leaves money alone", () => {
    expect(pieces("It costs $5 and $10 today")).toEqual([{ text: "It costs $5 and $10 today" }]);
    expect(pieces("N100, US$5 or 5$")).toHaveLength(1);
    expect(pieces("So $x$ is $$\\frac12$$ and \\(y\\).")).toEqual([{ text: "So " }, { tex: "x", big: false }, { text: " is " }, { tex: "\\frac12", big: true }, { text: " and " }, { tex: "y", big: false }, { text: "." }]);
  });
  it.each(["2x+1", "(x+1)/(x-2)", "sqrt(b^2-4ac)", "x<=3", "3e8", "sin(2x)", "x^-1", "-b±sqrt(2)", "50%", "2*3", "πr²", "1/2/3"])("previews %s as a real formula", (s) => {
    const t = toTex(s);
    expect(t).toBeTruthy();
    expect(() => katex.renderToString(t!, { throwOnError: true, strict: "error" })).not.toThrow();
  });
  it("shows no preview for words or half-typed maths", () => { for (const s of ["", "leaf", "2+", "(x", "H2O"]) expect(toTex(s)).toBeNull(); });
  it("writes formulas plainly for Word", () => {
    expect(readable("Area is $\\pi r^2$, and $x=\\frac{1}{2}$.")).toBe("Area is πr², and x=1/2.");
    expect(fromTex("\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}")).toBe("(-b±sqrt(b^2-4ac))/(2a)");
  });
  it("spots pages that lost their formulas", () => {
    expect(looksMaths("√ 2 b −4ac The roots are x = −b± 2a")).toBe(true);
    expect(looksMaths("The nucleus holds the DNA.")).toBe(false);
    expect(looksMaths("Already read: $\\sqrt{2}$ ± 1")).toBe(false);
  });
});

describe("formulas from an AI", () => {
  it("survive a reply that forgot to double its backslashes", () => {
    const bad = String.raw`{"items":[{"type":"card","front":"Roots of $ax^2+bx+c$?\nThink.","back":"$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$, $\theta\neq\beta\times\rho\nu$"}]}`;
    const good = String.raw`{"items":[{"type":"card","front":"Roots of $ax^2+bx+c$?\nThink.","back":"$x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}$, $\\theta\\neq\\beta\\times\\rho\\nu$"}]}`;
    for (const t of [bad, good]) expect(readItems(t, [1]).items[0]).toMatchObject({ front: "Roots of $ax^2+bx+c$?\nThink.", back: String.raw`$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$, $\theta\neq\beta\times\rho\nu$` });
  });
  it("refuse a gap inside a formula, and keep code", () => {
    expect(() => readItems(JSON.stringify([{ type: "gap", sentence: "So $x = ___$.", answers: ["2"] }]), [1])).toThrow();
    expect(readItems(JSON.stringify([{ type: "gap", sentence: "If $x+1=3$ then x is ___.", answers: ["2"] }, { type: "mcq", question: "Runs?", code: "let a = 1;", options: ["y", "n"] }]), [1]).items[1]).toMatchObject({ code: "let a = 1;" });
  });
});
