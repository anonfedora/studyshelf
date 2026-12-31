import { For, Show, createResource } from "solid-js";
import { type Course, type Streak, call, go, learner, learners, many, pct, pickLearner } from "./api";
import { Bar, Cover, Empty } from "./ui";

export function Progress() {
  const [data] = createResource(learner, async (id) => {
    const [week, shelf, streak] = await Promise.all([
      call<{ day: string; minutes: number }[]>("week", { learner: id }),
      call<{ courses: Course[] }>("shelf", { learner: id }),
      call<Streak>("streak", { learner: id }),
    ]);
    return { week, courses: shelf.courses, streak };
  });
  const sum = () => data.latest!.week.reduce((a, d) => a + d.minutes, 0);
  const top = () => Math.max(1, ...data.latest!.week.map((d) => d.minutes));
  return (
    <main class="screen">
      <header class="row wrap" style={{ gap: "8px" }}>
        <h1 class="grow">Progress</h1>
        <Show when={learners().length > 1}><For each={learners()}>{(l) => <button class="chip" aria-pressed={l.id === learner()} onClick={() => pickLearner(l.id)}>{l.name}</button>}</For></Show>
      </header>
      <Show when={data.latest}>
        <div class="two">
          <section class="card col" style={{ flex: "1 1 180px" }}>
            <p style={{ "font-size": "40px", "line-height": 1.05, "font-weight": 600, "letter-spacing": "-.02em" }}>{data.latest!.streak.current}</p>
            <p class="soft" style={{ margin: "6px 0 24px" }}>{data.latest!.streak.current > 0 ? `day${data.latest!.streak.current === 1 ? "" : "s"} in a row` : "finish a lesson to start a streak"}</p>
            <p class="soft small">Best: {many(data.latest!.streak.longest, "day")}</p>
          </section>
          <section class="card col" style={{ flex: "1 1 420px" }}>
            <p style={{ "font-size": "40px", "line-height": 1.05, "font-weight": 600, "letter-spacing": "-.02em" }}>{sum() >= 60 ? `${Math.floor(sum() / 60)} h ${sum() % 60} min` : `${sum()} min`}</p>
            <p class="soft" style={{ margin: "6px 0 24px" }}>watched in the last 7 days, on {data.latest!.week.filter((d) => d.minutes).length} of them</p>
            <div class="days"><For each={data.latest!.week}>{(d, i) => <div><span>{d.minutes ? `${d.minutes} min` : ""}</span><i style={{ height: `${Math.max(1, (d.minutes / top()) * 78)}%` }} /><span class="soft">{i() === 6 ? "Today" : d.day}</span></div>}</For></div>
          </section>
          <section class="col" style={{ flex: "1.3 1 480px", gap: "6px" }}>
            <h2>Your courses</h2>
            <For each={data.latest!.courses} fallback={<Empty title="No courses yet" text="Add a course and your progress shows up here." />}>{(k) => (
              <button class="hit" style={{ "min-height": "78px", border: 0, gap: "16px" }} onClick={() => go({ at: "lesson", course: k.id })}>
                <div class="thumb" style={{ width: "104px", height: "62px" }}><Cover cover={k.cover} /></div>
                <span class="grow"><span class="row"><strong class="grow cut">{k.title}</strong>{pct(k)}%</span><span class="row" style={{ margin: "7px 0 6px" }}><Bar value={pct(k)} label={k.title} /></span><span class="soft small">{k.done} of {k.lessons} lessons{k.answered ? `, ${k.right} of ${k.answered} answers right` : ""}</span></span>
              </button>)}
            </For>
          </section>
        </div>
      </Show>
    </main>
  );
}
