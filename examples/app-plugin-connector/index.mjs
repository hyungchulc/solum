// A sample connector for Solum. The guide is docs/plugins.md, and the types are in packages/core/src/appPlugins/sdk.ts.

/** Solum fetches, and only from the hosts in the manifest. The plugin needs no network of its own. */
async function ask(solum, values) {
  const answer = await solum.fetch(`https://en.wikipedia.org/w/api.php?${new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...values })}`, { accept: "application/json" });
  if (answer.status !== 200) throw new Error(`Wikipedia answered with the status ${answer.status}.`);
  return JSON.parse(answer.text).query ?? {};
}

const ENTITIES = { "&quot;": '"', "&#039;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
/** Solum shows text as it is, so what Wikipedia marks in it comes out. */
const plain = (html) => html.replace(/<[^>]*>/g, "").replace(/&(?:quot|#039|lt|gt|amp);/g, (entity) => ENTITIES[entity]);

/** @type {import("../../packages/core/src/appPlugins/sdk.ts").SolumPlugin} */
export default {
  connectors: {
    articles: {
      async search(solum, { query, limit }) {
        // There is no newest one here, so without words there is nothing to look for.
        if (!query) return { items: [] };
        const { search = [], searchinfo } = await ask(solum, { list: "search", srsearch: query, srlimit: String(Math.min(limit, 10)) });
        return {
          items: search.map(({ pageid, title, snippet, timestamp }) => ({
            id: String(pageid), title, about: ["article"], at: timestamp, text: plain(snippet).slice(0, 1000), link: `https://en.wikipedia.org/?curid=${pageid}`,
          })),
          more: (searchinfo?.totalhits ?? 0) > search.length,
        };
      },
      async read(solum, id) {
        const { pages = [] } = await ask(solum, { prop: "extracts", explaintext: "1", exintro: "1", pageids: id });
        // Only the beginning, so there is always more where the link leads.
        return { text: (pages[0]?.extract ?? "").slice(0, 50_000), more: true };
      },
    },
  },
};
