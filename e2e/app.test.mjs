// Opens the real app and uses it like a person would. Needs Windows or Linux (see README).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { Builder, By, Capabilities, Key, until } from "selenium-webdriver";

const dir = mkdtempSync(join(tmpdir(), "studyshelf-e2e-"));
const app = resolve("src-tauri/target/debug/studyshelf" + (process.platform === "win32" ? ".exe" : ""));
const file = (n) => resolve("e2e/files", n);
const asked = [];
let ai, driver, d, photo = "Handwritten Calvin cycle\nstroma [?]";

const items = { items: [
  { type: "mcq", question: "Where does the Calvin cycle run?", options: ["Stroma", "Thylakoid", "Nucleus", "Wall"], why: "It runs in the stroma.", page: 3 },
  { type: "tf", statement: "Leaves are thick and round.", answer: false, why: "They are thin and flat.", page: 1 },
  { type: "gap", sentence: "The green pigment is called ___.", answers: ["chlorophyll"], why: "It absorbs light.", page: 2 },
  { type: "card", front: "What do plants store light energy as?", back: "Sugar", page: 1 },
] };

const open = async () => {
  const c = new Capabilities().set("tauri:options", { application: app }).setBrowserName("wry");
  d = await new Builder().usingServer("http://127.0.0.1:4444/").withCapabilities(c).build();
  await see("Library");
};
const see = (text, ms = 15000) => d.wait(until.elementLocated(By.xpath(`//*[contains(normalize-space(text()),${JSON.stringify(text)})]`)), ms, `Never saw: ${text}`);
const button = (name) => By.xpath(`//button[normalize-space(.)=${JSON.stringify(name)} or @aria-label=${JSON.stringify(name)}]`);
const press = async (name) => {
  const b = await d.wait(until.elementLocated(button(name)), 10000, `No button: ${name}`);
  await d.wait(until.elementIsEnabled(b), 10000, `Button stayed off: ${name}`);
  await d.executeScript("arguments[0].scrollIntoView({block:'center'});arguments[0].click()", b);
};
const box = (label) => d.wait(until.elementLocated(By.xpath(`//*[self::input or self::textarea or self::select][@aria-label=${JSON.stringify(label)} or ancestor::label[starts-with(normalize-space(.),${JSON.stringify(label)})]]`)), 10000, `No box: ${label}`);
const fill = async (label, text) => { const b = await box(label); await b.clear(); await b.sendKeys(text); };
const upload = async (n) => (await d.wait(until.elementLocated(By.css("input[type=file]")), 5000)).sendKeys(file(n));
const value = async (label, want, ms = 60000) => { const b = await box(label); await d.wait(async () => want.test(await b.getAttribute("value")), ms, `${label} never matched ${want}`); };

before(async () => {
  ai = createServer((q, r) => {
    let b = "";
    q.on("data", (x) => (b += x)).on("end", () => {
      const m = JSON.parse(b).messages[0].content, text = typeof m === "string" ? m : m[0].text;
      asked.push({ key: q.headers.authorization, text, pictures: typeof m === "string" ? 0 : m.length - 1 });
      const say = text.startsWith("Summarise") ? "Leaves make sugar from light.\nChlorophyll is green." : text.startsWith("Make") ? "```json\n" + JSON.stringify(items) + "\n```" : text.startsWith("These photos") ? photo : "OK";
      r.setHeader("content-type", "application/json").end(JSON.stringify({ choices: [{ message: { content: say }, finish_reason: "stop" }] }));
    });
  });
  await new Promise((ok) => ai.listen(0, "127.0.0.1", ok));
  driver = spawn("tauri-driver", process.env.NATIVE_DRIVER ? ["--native-driver", process.env.NATIVE_DRIVER] : [], { env: { ...process.env, STUDYSHELF_DIR: dir }, stdio: "ignore" });
  await new Promise((ok) => setTimeout(ok, 1500));
  await open();
  // The app remembers the last quiz settings between runs, so begin with the usual ones.
  await d.executeScript("localStorage.removeItem('quiz')");
});
after(async () => {
  await d?.quit().catch(() => {});
  driver?.kill();
  ai?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test("starts with an empty shelf", () => see("Your shelf is empty"));

test("reads a PDF page by page", async () => {
  await press("Notes");
  await see("No notes yet");
  await upload("chapter.pdf");
  await see("chapter is in your notes");
  await see("Leaves are thin and flat");
  await press("Next"); await see("called chlorophyll");
  await press("Next"); await see("Calvin cycle runs in the stroma");
});

test("reads a Word file, with its list and table", async () => {
  await upload("cells.docx");
  await see("The nucleus holds the DNA.");
  const t = await d.findElement(By.css(".screenonly")).getText();
  assert.match(t, /Mitochondria release energy\.[\s\S]*Part[\s\S]*Job/);
});

test("explains files it can't open", async () => {
  await upload("locked.pdf"); await see("locked with a password");
  await upload("broken.pdf"); await see("couldn't be opened");
});

test("reads a scanned PDF with no internet", async () => {
  await upload("scanned.pdf");
  await see("scanned is in your notes", 90000);
  await see("The green pigment is chlorophyll");
});

test("reads a photo and saves it as a note", async () => {
  await press("Snap a page");
  await see("Add a photo of your notes");
  await upload("page.jpg");
  await value("Text found in the photo", /green pigment is chlorophyll[\s\S]*Calvin cycle runs in the stroma/);
  await value("Title", /^Photosynthesis$/, 5000);
  await press("Save note");
  const img = await d.wait(until.elementLocated(By.css(".sheet img")), 10000);
  await d.wait(async () => (await d.executeScript("return arguments[0].naturalWidth", img)) > 500, 10000, "The photo never showed");
});

test("connects an AI service", async () => {
  await press("AI settings"); await press("Another service");
  await fill("Address", `http://127.0.0.1:${ai.address().port}/v1`);
  await fill("Key", "secret-key"); await fill("Model", "small");
  await press("Save and test");
  await see("The AI is connected.");
  assert.equal(asked.at(-1).key, "Bearer secret-key");
  assert.ok(!(await d.getPageSource()).includes("secret-key"));
});

test("reads handwriting with the AI and marks doubtful words", async () => {
  await press("Snap a page"); await upload("page.jpg");
  await value("Text found in the photo", /chlorophyll/);
  await press("Read again with AI, better for handwriting");
  await value("Text found in the photo", /^Handwritten Calvin cycle\nstroma$/, 10000);
  await see("Check these words, they were hard to read: stroma");
  assert.equal(asked.at(-1).pictures, 1);
});

test("summarises a note and makes a quiz and cards from it", async () => {
  await press("Notes");
  await d.wait(until.elementLocated(By.xpath("//button[contains(@class,'pickrow')][contains(.,'chapter')]")), 10000).click();
  await see("Leaves are thin and flat");
  await press("Summarise"); await see("Leaves make sugar from light.");
  await press("Make a quiz");
  await press("Make 14 items");
  await see("Check before you save");
  assert.match(asked.at(-1).text, /\[Page 3\]\nThe Calvin cycle/);
  await press("Save 4 items");
  await see("1 card to review today");
});

test("runs the quiz through all three kinds", async () => {
  await press("Quiz"); await see("3 questions"); await press("Start quiz");
  await press("Stroma"); await press("Check answer"); await see("That's right"); await press("Next question");
  await press("True"); await press("Check answer"); await see("Not quite"); await press("Next question");
  await (await box("Missing word")).sendKeys("clorophyll", Key.RETURN);
  await see("The answer is");
  await press("See page 2 of the note"); await see("called chlorophyll");
  await press("Practice"); await see("2 of 3 right");
});

test("reviews a card, which then isn't due", async () => {
  await press("Start review"); await see("What do plants store light energy as?");
  await press("Show answer"); await see("Sugar");
  await d.findElement(By.xpath("//button[starts-with(.,'Good')]")).click();
  await see("1 card done"); await press("Back to practice"); await see("No cards due today");
});

test("shows formulas from a PDF properly, by reading its page as a picture", async () => {
  await press("Notes"); await upload("formulas.pdf");
  const offer = await d.wait(until.elementLocated(By.css(".offer")), 10000);
  assert.match(await offer.getText(), /^Page 1 may hold formulas/);
  photo = String.raw`The roots of $ax^2+bx+c=0$ are
$$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$$`;
  await press("Read it with AI");
  await see("1 page read.", 30000);
  assert.equal(asked.at(-1).pictures, 1);
  await d.wait(until.elementLocated(By.css(".screenonly .bigmaths .mfrac")), 10000);
  assert.equal((await d.findElements(By.css(".offer"))).length, 0);
  const font = await d.executeAsyncScript("const done=arguments[0];document.fonts.ready.then(()=>done([...document.fonts].filter(f=>f.family.startsWith('KaTeX')&&f.status==='loaded').length))");
  assert.ok(font > 0, "formula fonts load inside the app");
  await press("Next"); await see("Practise a little every day");
});

test("hides a label on a picture and shows it with the answer", async () => {
  await press("Practice"); await press("Write my own");
  await fill("What is it about?", "Cells"); await press("Start writing"); await press("Flashcards");
  await (await d.wait(until.elementLocated(By.css("input[data-picture]")), 5000)).sendKeys(file("cell.png"));
  await press("Cover labels");
  const area = await d.wait(until.elementLocated(By.css(".crop .area")), 5000), { width: w, height: h } = await area.getRect();
  const at = (x, y) => ({ origin: area, x: Math.round((x - 0.5) * w), y: Math.round((y - 0.5) * h) });
  await d.actions({ async: true }).move(at(0.77, 0.19)).press().move(at(0.85, 0.24)).move(at(0.95, 0.3)).release().perform();
  await press("Use this");
  await d.wait(async () => !(await d.findElements(By.css("dialog[open]"))).length, 10000, "The picture window never closed");
  await fill("Front", "What is hidden?"); await press("Add card"); await see("1 card added.");
  await press("Done"); await press("Cards"); await see("What is hidden?");
  const spot = () => d.executeScript("return document.querySelector('.face1 img').src");
  const covered = await spot();
  await press("Show answer");
  await d.wait(async () => (await spot()) !== covered, 5000, "The picture never changed");
  await d.wait(async () => (await d.executeScript("return document.querySelector('.face1 img').naturalWidth")) > 500, 5000);
  await press("Close");
});

test("runs out of time on a timed question", async () => {
  await press("Quiz"); await see("3 questions"); await press("Each question");
  const b = await d.wait(until.elementLocated(By.css("input[type=number]")), 5000);
  await d.executeScript("arguments[0].value='5';arguments[0].dispatchEvent(new Event('change',{bubbles:true}))", b);
  await press("Start quiz"); await see("0:05", 3000);
  await see("Time's up", 9000); await see("It runs in the stroma.");
  await press("Leave quiz");
});

test("keeps everything after closing and opening again", async () => {
  await d.quit();
  await open();
  await press("Practice"); await see("1 card to review today").catch(() => see("No cards due today")); await see("1 of 3 right");
  await press("Search"); await fill("Search courses, notes and the web", "mitochon"); await see("In your notes");
  await press("Notes"); await see("From a photo", 5000).catch(() => see("Photosynthesis"));
});
