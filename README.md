# StudyShelf

A fast, dark, offline-first learning app for macOS and Windows. Built with Rust, Tauri 2 and SolidJS.

## Run it on your Mac

You need [Node 20.19 or newer](https://nodejs.org), [Rust](https://rustup.rs) and Apple's command line tools (`xcode-select --install`).

```sh
npm install
npm run tauri dev       # try it
npm run tauri build     # make the app and .dmg, in src-tauri/target/release/bundle
```

The first build takes several minutes. Later ones are much quicker.

## Make the Windows installer

Either way gives you `StudyShelf_0.1.0_x64-setup.exe`.

- **On GitHub:** push this folder to a private repository, open Actions, choose "Build installers", then Run workflow. The Windows and Mac installers appear under Artifacts.
- **On a Windows computer:** install Node, Rust and the Microsoft C++ Build Tools, then run `npm install` and `npm run tauri build`. Use a stronger computer than the 4 GB laptop for this; that laptop only needs the finished installer.

The installers aren't signed. Windows may show "Windows protected your PC" (More info, then Run anyway). A Mac may block a copy downloaded from GitHub; a copy you built on that same Mac opens normally.

## Check on the first run

1. Add one YouTube video and play it, on both computers, in an installed copy and not only in `dev`.
2. Add a folder of MP4 files, play one, close the app halfway, and see that it resumes.
3. In Notes, bring in a PDF and snap a photo of a printed page, with the internet off.
4. Add an Internet Archive page, change the quality, and save a lesson for offline.
5. Export the library, import it on the other computer, and check the folder course offers "Find folder".
6. Save an AI or YouTube key, then look in Keychain Access (Mac) or Credential Manager (Windows) for `app.studyshelf.desktop`.

## YouTube key (optional)

Single videos work without one. Playlists and YouTube search need a free key: make a project in Google Cloud, enable "YouTube Data API v3", create an API key, and paste it under Add > YouTube. It's kept in this computer's own secure storage (Keychain on a Mac, Credential Manager on Windows). If that isn't available, it's kept in the library file instead, and the app says so.

## Updating from an older version

Replace the old project folder with this one and run `npm install` again. Your courses, progress, notes and scores carry over the first time the app opens. A copy of the old library is kept as `studyshelf-before-update-1.db` or `-2.db`. Any key already saved is moved into this computer's secure storage the first time the new version opens.

## AI for summaries and questions (optional)

Everything else works without it. Choose **AI settings** in Notes or Make:

- **Claude:** paste an API key from platform.claude.com. The provider bills it by use, separately from any Claude subscription.
- **Another service:** any service that follows the OpenAI chat format, including an AI running on your own computer (its address may start with `http://localhost`).
- **No key:** press the same buttons, copy the request into any AI chat, and paste the answer back.

The text or photo you pick is sent to the service you choose. The key is kept the same way as the YouTube key, above.

## Keeping a copy, or moving to another computer

In **Offline**, under "Your library", **Export library** saves everything — courses, progress, notes, decks and cards — to one file. Saved videos aren't included, since they can always be saved again; neither is any key. **Import library** opens a file like this on another computer (or this one): it shows what's inside first, backs up what's here now, and puts that backup straight back if anything goes wrong partway through. A saved video's path is cleared, since it won't exist on the new computer, and a folder course is marked as needing its folder.

## Mistakes

**Practice** collects every question you've gotten wrong, from lessons and decks alike, into a "Mistakes" quiz. A question drops off the list once you get it right twice in a row, on two different days — getting it right twice in one sitting doesn't count.

## Skills

Alongside Quiz, Cards and Mistakes, **Make** can turn a PDF, typed notes, or just a topic you type in with no material at all, into a **topic of skills**: a breakdown into units and skills, each with its own exercises, which you check and can trim before it's saved. Practising it always serves whichever skill you're weakest on next, rather than a fixed order, and a skill counts as mastered after enough right answers in a row.

A topic made from a typed topic alone, with nothing behind it, says so next to its name — the AI is working from general knowledge rather than material you gave it, unlike everywhere else in the app.

## Streak

Finishing a lesson — watching it through, or marking it done — counts that day towards a streak, shown on **Progress**. Finishing more than one lesson in a day only counts once; missing a day resets the streak to 1, not 0, and the longest run you've had is kept alongside the current one.

## When a folder course can't find its folder

If a folder of videos gets moved, renamed, or arrives on a new computer through Export/Import, its course says "Can't find its folder" in the Library. Open its options and choose **Find folder**: it matches each lesson to its new folder by the path it used to have, then by file name and size, and shows how many matched before you confirm. Progress, notes and questions are always kept, matched or not.

## Pasting questions and cards

```
Q: How many owners can a value have?
- As many as you like
* Exactly one
Why: Rust gives each value one owner.

Q: The Calvin cycle gives off oxygen.
Answer: false

Q: Leaves are green because of ___.
Answer: chlorophyll
```

`*` marks the right answer. Put code between two lines of three backticks. For flashcards, put one on each line: `front | back`.

## Formulas

Put a formula between `$` signs in any note, question or card: `$x^2$` or `$\frac{1}{2}$` (LaTeX). Use `$$ … $$` for one on its own line. Amounts like $5 are left alone.

In fill in the gap, type maths the ordinary way: `x^2`, `1/2`, `sqrt(2)`, `x >= 3`, `2x + 1`. Signs and symbols count. Order doesn't (`1 + 2x` is `2x + 1`), and equal values pass (`0.5` for `1/2`). An unfinished answer doesn't: `3*4` is wrong for `12`, and `x^2 - 1` is wrong where the answer is `(x-1)(x+1)`. If the answer has a unit, the unit has to be typed.

The text inside a PDF usually scrambles formulas. StudyShelf points out those pages and can read them as pictures, which needs an AI key.

## Tests

| Command | What it checks |
|---|---|
| `cd src-tauri && cargo test` | Library, upgrade, downloads, card schedule, skills and streaks, AI connection, export/import, protected keys, moved folders |
| `npm test` | Marking, pasted questions, AI answers, Word files, quiz and card screens |
| `npm run test:app` | Opens the real app and uses it, with a stand-in AI service |

The last one runs on Linux and Windows only, because macOS has no way to drive an app like this. Build first with `npm run tauri build -- --debug --no-bundle` and install the driver with `cargo install tauri-driver --version "^2" --locked`. Windows also needs Microsoft Edge Driver; set `NATIVE_DRIVER` to its path.

## Where things are

| Part | File |
|---|---|
| Database, search, recommendations, streak | `src-tauri/src/db.rs` |
| YouTube, Vimeo, Internet Archive, links, folders | `src-tauri/src/sources.rs` |
| Downloads | `src-tauri/src/downloads.rs` |
| Local video server and web players | `src-tauri/src/media.rs` |
| Notes, decks, flashcard schedule, mistakes, skills and mastery | `src-tauri/src/study.rs` |
| AI connection | `src-tauri/src/ai.rs` |
| Export and import | `src-tauri/src/backup.rs` |
| Keychain / Credential Manager | `src-tauri/src/keys.rs` |
| Marking, AI requests, Word files | `src/study.ts` |
| Reading and comparing maths | `src/maths.ts` |
| Quizzes and the countdown | `src/quiz.tsx` |
| Reading PDFs, photos and web pages | `src/reader.ts` |
| Screens | `src/*.tsx`, colours in `src/style.css` |

Your library is `studyshelf.db`, with a daily copy beside it, in
`~/Library/Application Support/app.studyshelf.desktop` (Mac) or `%APPDATA%\app.studyshelf.desktop` (Windows).

To try things without touching your library, set `STUDYSHELF_DIR` to an empty folder first.
