import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "../.env") });

const API_BASE = "https://dev.to/api";
const API_KEY = process.env.DEVTO_API_KEY;

function authHeaders(): Record<string, string> {
  if (!API_KEY) {
    throw new Error(
      "DEVTO_API_KEY is not set. Add it to .env to use publishing tools."
    );
  }
  return { "api-key": API_KEY, "Content-Type": "application/json" };
}

function publicHeaders(): Record<string, string> {
  return { "Content-Type": "application/json" };
}

async function devtoFetch(
  path: string,
  options: RequestInit = {}
): Promise<unknown> {
  const res = await fetch(`${API_BASE}${path}`, options);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Dev.to API error ${res.status}: ${body}`);
  }
  return res.json();
}

// ─── Server ────────────────────────────────────────────────────────────────

const server = new McpServer({
  name: "devto-mcp",
  version: "1.0.0",
});

// ─── READ TOOLS (no API key required) ──────────────────────────────────────

server.tool(
  "search_articles",
  "Search Dev.to articles by tag, username, or popularity. No API key required.",
  {
    tag: z.string().optional().describe("Filter by tag e.g. 'typescript'"),
    username: z.string().optional().describe("Filter by Dev.to username"),
    top: z
      .number()
      .optional()
      .describe("Return most popular articles from last N days"),
    per_page: z.number().optional().default(10).describe("Results per page (max 30)"),
    page: z.number().optional().default(1).describe("Page number"),
  },
  async ({ tag, username, top, per_page, page }) => {
    const params = new URLSearchParams();
    if (tag) params.set("tag", tag);
    if (username) params.set("username", username);
    if (top) params.set("top", String(top));
    params.set("per_page", String(per_page));
    params.set("page", String(page));

    const articles = (await devtoFetch(`/articles?${params}`, {
      headers: publicHeaders(),
    })) as Array<{
      id: number;
      title: string;
      url: string;
      user: { username: string };
      published_at: string;
      public_reactions_count: number;
      comments_count: number;
      reading_time_minutes: number;
      tags: string;
    }>;

    const results = articles.map((a) => ({
      id: a.id,
      title: a.title,
      url: a.url,
      author: a.user.username,
      published: a.published_at,
      reactions: a.public_reactions_count,
      comments: a.comments_count,
      reading_time_minutes: a.reading_time_minutes,
      tags: a.tags,
    }));

    return {
      content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
    };
  }
);

server.tool(
  "get_article",
  "Fetch full content of a single Dev.to article by its ID. No API key required.",
  {
    id: z.number().describe("The article ID"),
  },
  async ({ id }) => {
    const article = (await devtoFetch(`/articles/${id}`, {
      headers: publicHeaders(),
    })) as {
      id: number;
      title: string;
      description: string;
      url: string;
      body_markdown: string;
      user: { username: string; name: string };
      published_at: string;
      tags: string;
      series: string | null;
      public_reactions_count: number;
      comments_count: number;
      reading_time_minutes: number;
    };

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              id: article.id,
              title: article.title,
              description: article.description,
              url: article.url,
              author: article.user.name,
              username: article.user.username,
              published: article.published_at,
              tags: article.tags,
              series: article.series,
              reactions: article.public_reactions_count,
              comments: article.comments_count,
              reading_time_minutes: article.reading_time_minutes,
              body_markdown: article.body_markdown,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);


// ─── AUTH TOOLS (API key required) ─────────────────────────────────────────

server.tool(
  "list_my_articles",
  "List your own published and draft articles. Requires API key.",
  {
    state: z
      .enum(["published", "unpublished", "all"])
      .optional()
      .default("all")
      .describe("Filter by published state"),
    per_page: z.number().optional().default(20),
    page: z.number().optional().default(1),
  },
  async ({ state, per_page, page }) => {
    const params = new URLSearchParams({
      per_page: String(per_page),
      page: String(page),
    });

    let endpoint = "/articles/me";
    if (state === "published") endpoint = "/articles/me/published";
    else if (state === "unpublished") endpoint = "/articles/me/unpublished";

    const articles = (await devtoFetch(`${endpoint}?${params}`, {
      headers: authHeaders(),
    })) as Array<{
      id: number;
      title: string;
      published: boolean;
      published_at: string | null;
      url: string;
      tags: string;
      series: string | null;
      public_reactions_count: number;
      comments_count: number;
    }>;

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            articles.map((a) => ({
              id: a.id,
              title: a.title,
              published: a.published,
              published_at: a.published_at,
              url: a.url,
              tags: a.tags,
              series: a.series,
              reactions: a.public_reactions_count,
              comments: a.comments_count,
            })),
            null,
            2
          ),
        },
      ],
    };
  }
);

server.tool(
  "create_draft",
  "Create a new draft article on Dev.to. Does NOT publish it. Requires API key.",
  {
    title: z.string().describe("Article title"),
    body_markdown: z
      .string()
      .describe(
        "Article body in Markdown. Do NOT include YAML frontmatter here — use the other parameters instead."
      ),
    tags: z
      .array(z.string())
      .max(4)
      .optional()
      .describe("Up to 4 tags e.g. ['typescript', 'mcp']"),
    series: z.string().optional().describe("Series name to add article to"),
    canonical_url: z
      .string()
      .optional()
      .describe("Canonical URL if cross-posting from your own site"),
    cover_image: z.string().optional().describe("URL of cover image (must be externally hosted)"),
    description: z.string().optional().describe("Short description / subtitle"),
  },
  async ({ title, body_markdown, tags, series, canonical_url, cover_image, description }) => {
    if (/^---\s*\n/.test(body_markdown.trimStart())) {
      throw new Error(
        "body_markdown must not contain YAML frontmatter. Use the tool parameters (tags, series, etc.) instead — frontmatter in the body overrides JSON params and causes silent bugs."
      );
    }

    const payload: Record<string, unknown> = {
      article: {
        title,
        body_markdown,
        published: false,
        ...(tags && { tags }),
        ...(series && { series }),
        ...(canonical_url && { canonical_url }),
        ...(cover_image && { cover_image }),
        ...(description && { description }),
      },
    };

    const result = (await devtoFetch("/articles", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(payload),
    })) as { id: number; title: string; url: string; published: boolean };

    return {
      content: [
        {
          type: "text",
          text: `Draft created successfully.\n\nID: ${result.id}\nTitle: ${result.title}\nURL: ${result.url}\nPublished: ${result.published}`,
        },
      ],
    };
  }
);

server.tool(
  "update_article",
  "Update an existing draft or published article. Requires API key.",
  {
    id: z.number().describe("Article ID to update"),
    title: z.string().optional(),
    body_markdown: z
      .string()
      .optional()
      .describe("Updated body. Do NOT include YAML frontmatter."),
    tags: z.array(z.string()).max(4).optional(),
    series: z.string().optional(),
    canonical_url: z.string().optional(),
    cover_image: z.string().optional(),
    description: z.string().optional(),
  },
  async ({ id, title, body_markdown, tags, series, canonical_url, cover_image, description }) => {
    const article: Record<string, unknown> = {};
    if (title !== undefined) article.title = title;
    if (body_markdown !== undefined) article.body_markdown = body_markdown;
    if (tags !== undefined) article.tags = tags;
    if (series !== undefined) article.series = series;
    if (canonical_url !== undefined) article.canonical_url = canonical_url;
    if (cover_image !== undefined) article.cover_image = cover_image;
    if (description !== undefined) article.description = description;

    const result = (await devtoFetch(`/articles/${id}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ article }),
    })) as { id: number; title: string; url: string; published: boolean };

    return {
      content: [
        {
          type: "text",
          text: `Article updated.\n\nID: ${result.id}\nTitle: ${result.title}\nURL: ${result.url}\nPublished: ${result.published}`,
        },
      ],
    };
  }
);

server.tool(
  "publish_article",
  "Publish an existing draft article. This makes it publicly visible. Requires API key.",
  {
    id: z.number().describe("Article ID to publish"),
  },
  async ({ id }) => {
    const result = (await devtoFetch(`/articles/${id}`, {
      method: "PUT",
      headers: authHeaders(),
      body: JSON.stringify({ article: { published: true } }),
    })) as { id: number; title: string; url: string; published: boolean };

    return {
      content: [
        {
          type: "text",
          text: `Article published!\n\nID: ${result.id}\nTitle: ${result.title}\nURL: ${result.url}`,
        },
      ],
    };
  }
);

server.tool(
  "get_article_analytics",
  "Get engagement metrics for one of your articles. Note: Dev.to API does not expose page views — only reactions and comments are available. Requires API key.",
  {
    id: z.number().describe("Article ID"),
  },
  async ({ id }) => {
    const article = (await devtoFetch(`/articles/${id}`, {
      headers: publicHeaders(),
    })) as {
      id: number;
      title: string;
      url: string;
      published_at: string;
      public_reactions_count: number;
      positive_reactions_count: number;
      comments_count: number;
      reading_time_minutes: number;
    };

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              id: article.id,
              title: article.title,
              url: article.url,
              published_at: article.published_at,
              public_reactions: article.public_reactions_count,
              positive_reactions: article.positive_reactions_count,
              comments: article.comments_count,
              reading_time_minutes: article.reading_time_minutes,
              note: "Page view counts are not available via the Dev.to API.",
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

server.tool(
  "list_series",
  "List all series names from your published and draft articles. Requires API key.",
  {},
  async () => {
    const articles = (await devtoFetch("/articles/me?per_page=1000", {
      headers: authHeaders(),
    })) as Array<{ series: string | null; title: string; id: number }>;

    const seriesMap = new Map<string, { count: number; article_ids: number[] }>();
    for (const a of articles) {
      if (a.series) {
        const entry = seriesMap.get(a.series) ?? { count: 0, article_ids: [] };
        entry.count++;
        entry.article_ids.push(a.id);
        seriesMap.set(a.series, entry);
      }
    }

    const result = Array.from(seriesMap.entries()).map(([name, data]) => ({
      series: name,
      article_count: data.count,
      article_ids: data.article_ids,
    }));

    return {
      content: [
        {
          type: "text",
          text:
            result.length === 0
              ? "No series found in your articles."
              : JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ─── Start ──────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
