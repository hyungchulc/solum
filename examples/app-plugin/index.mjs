// A sample app plugin for Solum. The guide is docs/plugins.md, and the types are in packages/core/src/appPlugins/sdk.ts.

const entries = async (solum) => (await solum.storage.get("entries")) ?? [];

async function makeTask(solum, title) {
  await solum.records.create({ type: "task", title: `Read: ${title}`, tags: ["reading"] });
  await solum.storage.set("entries", (await entries(solum)).filter((entry) => entry !== title));
}

async function next(solum) {
  const [title] = await entries(solum);
  if (title === undefined) return { message: "Nothing on the list yet." };
  await makeTask(solum, title);
  return { message: `Made a task: Read: ${title}` };
}

/** What the panel shows: always all of it, made anew from what is stored. */
async function view(solum, note, related = []) {
  const all = await entries(solum);
  return {
    blocks: [
      ...(note ? [{ type: "text", text: note, style: "muted" }] : []),
      { type: "form", id: "add", submit: "Add", fields: [{ name: "title", label: "What do you want to read?", type: "text", required: true }] },
      ...(all.length
        ? [
            { type: "table", columns: ["#", "Title"], rows: all.map((title, index) => [index + 1, title]) },
            { type: "form", id: "task", submit: "Make a task", fields: [
              { name: "title", label: "Entry", type: "choice", options: all.map((title) => ({ value: title, label: title })), value: all[0] },
            ] },
          ]
        : [{ type: "text", text: "Nothing on the list yet." }]),
      ...(related.length
        ? [{ type: "text", text: "You already have", style: "heading" }, { type: "list", items: related.map(({ title, excerpt }) => ({ title, detail: excerpt })) }]
        : []),
    ],
  };
}

/** @type {import("../../packages/core/src/appPlugins/sdk.ts").SolumPlugin} */
export default {
  commands: {
    open: () => ({ panel: "list" }),
    next,
  },
  // Every morning, while the user lets the plugin run by itself. The message goes into the history of the scheduler.
  jobs: { morning: next },
  panels: {
    list: {
      open: (solum) => view(solum),
      async action(solum, { id, values }) {
        const title = String(values.title ?? "").trim().slice(0, 200);
        if (!title) return view(solum, "Write a title first.");
        if (id === "task") {
          await makeTask(solum, title);
          return view(solum, `Made a task: Read: ${title}`);
        }
        const all = await entries(solum);
        if (!all.includes(title)) await solum.storage.set("entries", [...all, title].slice(-50));
        // The user can say no to this permission, and the list still works.
        const related = await solum.records.search(title, { limit: 3 }).catch((error) => {
          if (error.code !== "not_allowed") throw error;
          return [];
        });
        return view(solum, undefined, related);
      },
    },
  },
};
