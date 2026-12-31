# Low-Level Design (LLD)

This document provides details on specific modules, database schemas, interfaces, component properties, and algorithmic behaviors.

## Code Interfaces & Types

### Project Item Type

Defined in [types/index.ts](portfolio/types/index.ts):

```typescript
export interface ProjectItem {
  project: string;
  description: string;
  technologies: string[];
  links: ProjectLink[];
  highlight?: string; // Set to "PINNED" if repo contains 'pin' topic
  stars?: number;
  forks?: number;
  updatedAt?: string;
  language?: string;
}
```

---

## Detailed Component Specifications

### 1. GitHub API Service (`lib/github.ts`)

Unified fetch client containing central network configurations:

- **`githubFetch<T>(endpoint, options)`**:
  - Automatically loads `process.env.GITHUB_TOKEN` to set the `Authorization: Bearer <token>` header if configured.
  - Formats default headers including `Accept` and `User-Agent`.
  - Configures default 1-hour static cache revalidation (`next: { revalidate: 3600 }`).
- **`getGithubUsername()`**:
  - Checks environment variables (`NEXT_PUBLIC_GITHUB_USERNAME` and `GITHUB_USERNAME`) before using the fallback values in `config/contact-info.ts`.
- **`getGithubRepoReadme(repoName)`**:
  - Fetches the repository's default README.
  - Decodes base64 string safely by striping line breaks and decoding with `Buffer.from(content, "base64").toString("utf8")`.

### 2. Client-Side State Management (`ProjectsList.tsx`)

Manages five interactive state hooks:

```typescript
const [searchQuery, setSearchQuery] = useState("");
const [selectedTopic, setSelectedTopic] = useState("all");
const [sortBy, setSortBy] = useState<"name" | "updated">("name");
const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
const [featuredOnly, setFeaturedOnly] = useState(false);
const [currentPage, setCurrentPage] = useState(1);
```

#### Pagination Ellipsis Mathematics

The page list button array is derived as follows:

- Let $T$ be the total pages.
- If $T \le 4$, render all page buttons: $[1, \dots, T]$.
- If $T > 4$:
  - Always render the first two page buttons: $[1, 2]$.
  - If current page index $C$ is in the middle slot ($C > 2$ and $C < T - 1$):
    - If $C > 3$, append `"...."` separator.
    - Append the current page number $C$ to the array.
    - If $C < T - 2$, append `"...."` separator.
  - If $C$ is not in the middle, append a single `"...."` separator.
  - Always render the last two page buttons: $[T - 1, T]$.

### 3. Hydration-Safe Mermaid Compiler (`MermaidRenderer.tsx`)

- Renders code blocks matching class `language-mermaid`.
- In Next.js, importing heavy browser-only libraries like `mermaid` at the top level causes `ReferenceError: document is not defined` during Server-Side Rendering (SSR).
- **Resolution**:
  - `MermaidRenderer` is configured as a client component (`"use client"`).
  - All references to `mermaid` are dynamically imported inside `useEffect` (`const mermaid = (await import("mermaid")).default`), keeping server bundle size small and preventing Node.js SSR compilation failures.
  - A random element ID is generated dynamically to compile the SVG string asynchronously (`await mermaid.render(id, chart)`), updating the DOM state inside the client browser.

### 4. Markdown Hydration Fixes (`app/projects/[repoName]/page.tsx`)

- Standard markdown compilers wrap fenced code blocks inside nested `<pre><code>` containers.
- If a custom `code` component returns a block element like `MermaidRenderer`, nesting a block element inside a paragraph `<p>` tag violates HTML specs and triggers React hydration failures.
- **Resolution**:
  - The custom `pre` node mapper evaluates its children. If the child is a code block containing class `language-mermaid`, it strips out the parent `<pre>` tag container and returns the child node directly.
  - This allows the `MermaidRenderer` component to draw dynamic SVG charts as standalone block containers, preventing HTML violations and rendering clean responsive grids.

### 5. Resume LLM Client (`lib/llm.ts`)

- **`generateResume(systemPrompt, userPrompt)`**: Calls OpenRouter (`/chat/completions`) using `OPENROUTER_API_KEY`.
- Discovers free text chat models from the OpenRouter models catalog and caches the ranked shortlist in memory (1 day TTL, with stale-cache fallback if the catalog fetch fails).
- Any free text chat model is allowed (no family preference, keyword blocklist, or reasoning filter). Only excludes `openrouter/*` meta-routers and `~` duplicate alias slugs. Ranks by JSON mode support (`response_format` / `structured_outputs`), then smaller context length.
- Picks the single top-ranked model and makes exactly one `/chat/completions` call per generation with `model` (no `models` array, no batching, no retries on 429 or invalid JSON), plus `provider: { sort: "throughput", require_parameters: true }` to pick the highest-throughput provider endpoint for that model. No `max_tokens` cap.
- If that single call fails or returns invalid JSON, throws immediately and clears `modelCache` (in-memory only, no extra LLM call) so the next run rediscovers models from the catalog (1-day cache still used for normal runs).
- Sets no client-side abort timeout (`AbortSignal`); execution is bounded by the route's `maxDuration` on Vercel.
- Validates the response is JSON and contains a `work` array before returning.

### 6. Resume Context Builder (`lib/resume.ts`)

- **`buildResumeContext()`**: Aggregates data from `contactInfo`, `careerData`, `educationData`, and top 20 GitHub repos into a structured context object.
- **`buildPrompt(ctx, role)`**: Generates an ATS-optimized prompt with JSON schema, rules for quantification, reverse-chronological ordering, and role-specific tailoring.

### 7. MongoDB Connection (`lib/mongodb.ts`)

- Singleton pattern: caches `MongoClient` and `Db` across hot reloads.
- **`getResumesCollection()`**: Returns `resumes` collection.
- **`serializeId(doc)`**: Converts MongoDB `ObjectId` to string for client consumption.

### 8. Last-Resume Generation Window (`lib/resume-policy.ts`)

- **`getResumeGenerationWindowMs(nodeEnv)`**: Returns `1_000` ms in `development` and `24 * 60 * 60 * 1000` ms (1 day) otherwise.
- **`checkLastResumeCooldown(lastCreatedAt, nowMs, windowMs)`**: Compares the `createdAt` of the most recent document in `resumes` against `windowMs`; returns `{ allowed, retryAfterMs }`.
- **`ONE_RESUME_PER_DAY_ERROR`**: `"One resume per day is allowed"`.
- **`POST /api/resume/generate`** (`app/api/resume/generate/route.ts`):
  - Exports `maxDuration = 30`.
  - Validates `role` (400 if missing), then checks the latest `resumes` document's `createdAt`. If within the window, returns HTTP 429 `{ error: "One resume per day is allowed" }` without calling the LLM.
  - Otherwise schedules generation inside Next.js `after()` (build context → `generateResume` → `postProcessResume` → `insertOne` into `resumes`) and immediately returns HTTP 202 `{ status: "processing", message }` with `Cache-Control: no-store`.
  - Background errors are logged with `console.error`; failed runs do not insert into `resumes` (and therefore do not consume the daily window).
  - Note: on Vercel, `after()` shares the function's `maxDuration` budget; locally `next dev` ignores `maxDuration`.

### 9. Resume Types (`types/resume.ts`)

- `ResumeData`: Core shape (`basics`, `work`, `education`, `skills`, `projects`).
- `ResumeDocument`: Extends `ResumeData` with `_id`, `role`, `createdAt`.
- `JobRole`: Union type of 4 role strings.
- `JOB_ROLES`: Const array for iteration.

### 10. Client Cooldown & Background Notice (`app/resume/components/ResumeBuilder.tsx`)

- No `localStorage` timestamps. Fetches `/api/resume/latest` on mount and computes the cooldown from `resume.createdAt` via `checkLastResumeCooldown`, ticking every second.
- Button shows `Generate New Resume in <remaining>` while cooling down (1 day in prod, 1s locally).
- Clicking Generate POSTs to `/api/resume/generate` (only brief `loading` state during the request; existing preview stays visible):
  - On HTTP 202: displays the server `message` in a non-blocking info banner telling the visitor to come back after some time to see the latest generated resume.
  - On HTTP 429 / errors: displays `error` from the server (e.g. `One resume per day is allowed`) in the error box.
- Newly completed background resumes appear on the next page load/visit via the `/api/resume/latest` and `/api/resume/history` fetches (existing `Cache-Control` headers preserved).
