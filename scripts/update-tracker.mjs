// Auto-updates the achievement tracker + stats cards from the GitHub API.
// Runs daily via .github/workflows/update-tracker.yml and commits only when
// a number actually changed. No dependencies - Node 20+ global fetch.
//
// Also generated: Recent activity (latest PRs/issues/releases) and a
// self-hosted metrics card (metrics-style render, no third-party action).
// Computable from the API: Pull Shark (merged PRs), external merged PRs,
// Starstruck (best repo stars), repos, total stars, forks, followers,
// Finishing Touch (merged PRs in the github org), the Currently block
// (latest release overall, newest own repo, focus totals, release count),
// and the achievement summary (unlocked list + closest-next progress).
// NOT computable: Galaxy Brain + Pair Extraordinaire counts and the
// one-time badge flags (Quickdraw/YOLO/Public Sponsor - no public API
// exposes a user's badge state, discussion-answer counts, or private
// sponsorships to the repo workflow token) - those live in
// assets/tracker-manual.json and are preserved verbatim. Edit that file
// by hand when they move.

import { access, readFile, writeFile } from "node:fs/promises";

const USER = "MaskirovkaOtdel";
const API = "https://api.github.com";
const TOKEN = process.env.GITHUB_TOKEN;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The search API allows roughly 30 requests/minute per token and this
// script shares the installation token with other activity, so a plain
// 403 rate-limit response is retried with backoff (retry-after header
// first, then the rate-limit reset time, capped) instead of failing
// the whole daily run. Non-rate-limit errors throw immediately, in
// the same message format callers already rely on (for example 404).
async function api(path) {
	let lastErr = null;
	for (let attempt = 0; attempt < 5; attempt++) {
		const res = await fetch(`${API}${path}`, {
			headers: {
				accept: "application/vnd.github+json",
				...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
				"user-agent": "profile-tracker",
			},
		});
		if (res.ok) return res.json();
		const body = await res.text();
		lastErr = new Error(`GET ${path} -> ${res.status} ${body}`);
		const isRateLimit =
			(res.status === 403 || res.status === 429) &&
			/rate limit/i.test(body);
		if (!isRateLimit || attempt === 4) throw lastErr;
		let waitSec = Number(res.headers.get("retry-after")) || 0;
		if (!waitSec) {
			const reset = Number(res.headers.get("x-ratelimit-reset")) || 0;
			if (reset) waitSec = Math.max(0, reset - Math.floor(Date.now() / 1000) + 2);
		}
		if (!waitSec) waitSec = 15 * (attempt + 1);
		waitSec = Math.min(Math.max(waitSec, 5), 65);
		console.log(`rate limited on ${path.split("?")[0]} - waiting ${waitSec}s (attempt ${attempt + 1})`);
		await sleep(waitSec * 1000);
	}
	throw lastErr;
}

// Same as api(), but returns null on 404 instead of throwing - used for
// optional repos (for example ToolLocker before it is created).
async function apiOptional(path) {
	try {
		return await api(path);
	} catch (err) {
		if (String(err.message).includes("-> 404")) return null;
		throw err;
	}
}

async function searchCount(query) {
	const data = await api(
		`/search/issues?q=${encodeURIComponent(query)}&per_page=100`,
	);
	return data;
}

// Search with explicit recency ordering - used by Recent activity so the
// block always shows the latest items first, not the most relevant.
async function searchRecent(query, perPage = 5) {
	const data = await api(
		`/search/issues?q=${encodeURIComponent(query)}&per_page=${perPage}&sort=updated&order=desc`,
	);
	return data;
}

// Make an arbitrary GitHub title safe for a one-line markdown bullet:
// collapse whitespace, replace em/en dashes (profile rule: hyphens
// only), escape brackets and pipes, cap the length.
function cleanTitle(title, max = 90) {
	let t = String(title ?? "")
		.replace(/[\u2014\u2013]/g, "-")
		.replace(/[\[\]]/g, "")
		.replace(/\|/g, "/")
		.replace(/\s+/g, " ")
		.trim();
	if (t.length > max) t = `${t.slice(0, max - 3)}...`;
	return t;
}

function repoOf(item) {
	return item.repository_url?.split("/repos/")[1] ?? "";
}

function nextTier(value, tiers) {
	for (const tier of tiers) if (value < tier) return tier;
	return null; // max tier reached
}

function tierLabel(value, tiers, names) {
	const next = nextTier(value, tiers);
	if (next === null) return "Gold reached";
	return `${value} / ${next} to ${names[next] ?? "next tier"}`;
}

const THEMES = {
	dark: {
		bg: "#0F172A",
		panel: "#111C33",
		stroke: "#1E3A5F",
		track: "#16233F",
		title: "#F8FAFC",
		row: "#F8FAFC",
		sub: "#94A3B8",
		val: "#94A3B8",
	},
	light: {
		bg: "#F8FAFC",
		panel: "#FFFFFF",
		stroke: "#CBD5E1",
		track: "#E2E8F0",
		title: "#0F172A",
		row: "#0F172A",
		sub: "#64748B",
		val: "#64748B",
	},
};

function cardShell(theme, height, title, subtitle, body) {
	const t = THEMES[theme];
	return `<svg xmlns="http://www.w3.org/2000/svg" width="860" height="${height}" viewBox="0 0 860 ${height}" role="img" aria-label="${title}">
<defs><linearGradient id="edge" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#38BDF8"/><stop offset="0.5" stop-color="#818CF8"/><stop offset="1" stop-color="#38BDF8"/></linearGradient>
<linearGradient id="bar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0284C7"/><stop offset="0.6" stop-color="#38BDF8"/><stop offset="1" stop-color="#818CF8"/></linearGradient></defs>
<style>text{font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif}.title{fill:${t.title};font-size:19px;font-weight:700}.sub{fill:${t.sub};font-size:12.5px}.row{fill:${t.row};font-size:14px;font-weight:600}.val{fill:${t.val};font-size:12.5px}.big{fill:${t.row};font-size:26px;font-weight:700}.lab{fill:${t.sub};font-size:11.5px;letter-spacing:1px}</style>
<rect width="860" height="${height}" rx="14" fill="${t.bg}"/><rect x="1" y="1" width="858" height="${height - 2}" rx="14" fill="${t.panel}" stroke="${t.stroke}"/><rect x="1" y="1" width="858" height="3" rx="1.5" fill="url(#edge)"/><text class="title" x="32" y="42">${title}</text><text class="sub" x="32" y="63">${subtitle}</text>
${body}</svg>
`;
}

function barRow(theme, y, label, value, target, suffix) {
	const t = THEMES[theme];
	const width = Math.max(value > 0 ? 10 : 0, Math.round((796 * Math.min(value, target)) / target));
	return `<text class="row" x="32" y="${y}">${label}</text><text class="val" x="828" y="${y}" text-anchor="end">${value} / ${target} ${suffix}</text><rect x="32" y="${y + 10}" width="796" height="10" rx="5" fill="${t.track}" stroke="${t.stroke}"/><rect x="32" y="${y + 10}" width="${width}" height="10" rx="5" fill="url(#bar)"/>`;
}

function achievementCard(theme, s, today) {
	const sharkTarget = nextTier(s.mergedPrs, [2, 16, 128, 1024]) ?? 1024;
	const sharkSuffix = `to ${{ 16: "Bronze", 128: "Silver", 1024: "Gold" }[sharkTarget] ?? "Gold"}`;
	const starTarget = nextTier(s.bestStars, [16, 128, 512, 4096]) ?? 4096;
	const starSuffix = `to ${{ 16: "Base", 128: "Bronze", 512: "Silver", 4096: "Gold" }[starTarget] ?? "Gold"}`;
	const body = [
		barRow(theme, 96, "Pull Shark", s.mergedPrs, sharkTarget, sharkSuffix),
		barRow(theme, 154, "Starstruck", s.bestStars, starTarget, starSuffix),
		barRow(theme, 212, "External merged PRs", s.externalPrs, 100, "to Claude for OSS"),
	].join("");
	return cardShell(
		theme,
		288,
		"Achievement hunt",
		`Earned through real merged work. Auto-updated ${today}.`,
		body,
	);
}

// Transparent home-grown rating (NOT github-readme-stats): weighted points
// from public API metrics only. Grade thresholds are fixed so the rating
// only moves when the underlying work does.
function rating(s) {
	const score =
		s.mergedPrs * 6 +
		s.externalPrs * 10 +
		s.totalStars * 4 +
		s.followers * 1 +
		s.publicRepos * 2 +
		s.forks * 3;
	const grades = [
		[800, "S"],
		[450, "A+"],
		[300, "A"],
		[180, "B+"],
		[90, "B"],
		[45, "C+"],
		[0, "C"],
	];
	const idx = grades.findIndex(([min]) => score >= min);
	const [min, grade] = grades[idx];
	const next = idx > 0 ? grades[idx - 1] : null;
	return { score, grade, floor: min, nextGrade: next?.[1] ?? null, nextAt: next?.[0] ?? null };
}

function statsCard(theme, s, today) {
	const cells = [
		["PUBLIC REPOS", s.publicRepos],
		["TOTAL STARS", s.totalStars],
		["FOLLOWERS", s.followers],
		["MERGED PRS", s.mergedPrs],
		["EXTERNAL MERGED PRS", s.externalPrs],
		["FORKS", s.forks],
	];
	const grid = cells
		.map(([label, value], i) => {
			const col = i % 3;
			const row = Math.floor(i / 3);
			const x = 32 + col * 272;
			const y = 118 + row * 78;
			return `<text class="big" x="${x}" y="${y}">${value}</text><text class="lab" x="${x}" y="${y + 22}">${label}</text>`;
		})
		.join("");
	const r = rating(s);
	const span = r.nextAt ? r.nextAt - r.floor : 1;
	const progress = r.nextAt ? Math.min(1, (r.score - r.floor) / span) : 1;
	const ratingRow = `<text class="big" x="32" y="316">${r.grade}</text><text class="lab" x="110" y="300">PROFILE RATING - ${r.score} PTS</text><text class="lab" x="110" y="322">${r.nextAt ? `${r.nextAt - r.score} pts to ${r.nextGrade}` : "Top grade"}</text><rect x="380" y="292" width="448" height="10" rx="5" fill="${THEMES[theme].track}" stroke="${THEMES[theme].stroke}"/><rect x="380" y="292" width="${Math.round(448 * progress)}" height="10" rx="5" fill="url(#bar)"/>`;
	return cardShell(theme, 348, "By the numbers", `Live GitHub stats. Auto-updated ${today}.`, grid + ratingRow);
}

const LANG_COLORS = {
	TypeScript: "#3178c6",
	JavaScript: "#f1e05a",
	PHP: "#4F5D95",
	Python: "#3572A5",
	Shell: "#89e051",
	HTML: "#e34c26",
	CSS: "#663399",
	Vue: "#41b883",
	Go: "#00ADD8",
	"C#": "#178600",
	Rust: "#dea584",
	Blade: "#f7523f",
	SCSS: "#c6538c",
	Dockerfile: "#384d54",
	Other: "#64748B",
};

function languagesCard(theme, langs, today) {
	const total = langs.reduce((sum, [, bytes]) => sum + bytes, 0);
	let offset = 0;
	const segments = langs
		.map(([name, bytes]) => {
			const width = (bytes / total) * 796;
			const seg = `<rect x="${32 + offset}" y="86" width="${Math.max(width - 2, 2)}" height="14" fill="${LANG_COLORS[name] ?? "#64748B"}"/>`;
			offset += width;
			return seg;
		})
		.join("");
	const rows = langs
		.map(([name, bytes], i) => {
			const col = i % 2;
			const row = Math.floor(i / 2);
			const x = 32 + col * 406;
			const y = 140 + row * 34;
			const pct = ((bytes / total) * 100).toFixed(1);
			return `<circle cx="${x + 5}" cy="${y - 4}" r="5" fill="${LANG_COLORS[name] ?? "#64748B"}"/><text class="row" x="${x + 20}" y="${y}">${name}</text><text class="val" x="${x + 380}" y="${y}" text-anchor="end">${pct}%</text>`;
		})
		.join("");
	const height = 140 + Math.ceil(langs.length / 2) * 34 + 16;
	return cardShell(theme, height, "Languages", `Share of code across public repos, by bytes. Auto-updated ${today}.`, segments + rows);
}

// Self-hosted equivalent of a lowlighter/metrics render. The real
// metrics action needs a personal token with broad scopes stored as a
// repo secret for most plugins; this card is generated by the same
// daily workflow from the same API data, with no extra token and no
// third-party action. Numbers are totals at run time - no estimates.
function metricsCard(theme, m, today) {
	const cells = [
		["MERGED PRS", m.mergedPrs],
		["OPEN PRS", m.openPrs],
		["EXTERNAL MERGED PRS", m.externalPrs],
		["ISSUES AUTHORED", m.issuesAuthored],
		["RELEASES PUBLISHED", m.releasesTotal],
		["FOLLOWING", m.following],
	];
	const grid = cells
		.map(([label, value], i) => {
			const col = i % 3;
			const row = Math.floor(i / 3);
			const x = 32 + col * 272;
			const y = 118 + row * 78;
			return `<text class="big" x="${x}" y="${y}">${value}</text><text class="lab" x="${x}" y="${y + 22}">${label}</text>`;
		})
		.join("");
	const denom = m.mergedPrs + m.openPrs;
	const mergePct = denom > 0 ? Math.round((m.mergedPrs / denom) * 100) : 0;
	const bar = `<text class="lab" x="32" y="300">PR MERGE SHARE - ${mergePct}% OF MY PRS (MERGED VS STILL OPEN)</text><rect x="32" y="312" width="796" height="10" rx="5" fill="${THEMES[theme].track}" stroke="${THEMES[theme].stroke}"/><rect x="32" y="312" width="${Math.round((796 * mergePct) / 100)}" height="10" rx="5" fill="url(#bar)"/>`;
	return cardShell(
		theme,
		348,
		"Metrics",
		`Self-hosted metrics render (metrics-style, no third-party action). Auto-updated ${today}.`,
		grid + bar,
	);
}

function tableRows(s, manual, finishing = 0) {
	const shark = tierLabel(s.mergedPrs, [2, 16, 128, 1024], {
		16: "Bronze",
		128: "Silver",
		1024: "Gold",
	});
	const star = tierLabel(s.bestStars, [16, 128, 512, 4096], {
		16: "Base",
		128: "Bronze",
		512: "Silver",
		4096: "Gold",
	});
	const unlocked = (v) => (v >= 2 ? "Unlocked" : "Hunting");
	return [
		`| Pull Shark | Merged pull requests | 2 / 16 / 128 / 1024 | ${s.mergedPrs >= 2 ? "Unlocked" : "Hunting"} - ${shark} |`,
		`| Quickdraw | Close an issue or PR within 5 minutes | One-time | ${manual.quickdraw ? "Unlocked" : "Hunting"} |`,
		`| Pair Extraordinaire | Co-authored commits on merged PRs | 1 / 10 / 24 / 48 | ${manual.pair >= 1 ? "Unlocked" : "Hunting"} - ${manual.pair}/1 to Base |`,
		`| Galaxy Brain | Accepted answers in repository Discussions | 2 / 8 / 16 / 32 | ${unlocked(manual.galaxy)} - ${manual.galaxy}/2 to Base |`,
		`| Starstruck | Stars on one repository | 16 / 128 / 512 / 4096 | ${s.bestStars >= 16 ? "Unlocked" : "Hunting"} - best repo ${star} |`,
		`| YOLO | Merge my own PR without review | One-time | ${manual.yolo ? "Unlocked" : "Hunting"} |`,
		`| Public Sponsor | Sponsor open source via GitHub Sponsors | One-time | ${manual.sponsor ? "Unlocked" : "Parked"} |`,
		`| Finishing Touch | Merged PRs improving GitHub UI quality | 1 / 4 / 16 / 32 | ${finishing >= 1 ? `Unlocked - ${finishing} merged in the github org` : "Long shot - 0 merged in the github org"} |`,
	].join("\n");
}

// --- live contribution status (generated README block) ---
// Honest-status rules: a merged upstream PR is a contribution; an open
// upstream PR is pending review; branches on my fork are work in progress
// only and are never described as contributions until merged upstream.

const CONTRIB_TARGETS = [
	{ label: "Tokless", upstream: "HoangP8/tokless", fork: "tokless" },
	{ label: "Flock", upstream: "flock-php/flock", fork: "flock" },
];

async function targetStatus(t) {
	const merged = await searchCount(
		`author:${USER} is:pr is:merged repo:${t.upstream}`,
	);
	const open = await searchCount(
		`author:${USER} is:pr is:open repo:${t.upstream}`,
	);
	const forkRepo = await apiOptional(`/repos/${USER}/${t.fork}`);
	let waveBranches = 0;
	if (forkRepo) {
		const branches = await api(
			`/repos/${USER}/${t.fork}/branches?per_page=100`,
		);
		waveBranches = branches.filter(
			(b) => b.name !== forkRepo.default_branch,
		).length;
	}
	const openList = open.items.map((i) => `#${i.number}`).join(", ");
	const parts = [
		`${merged.total_count} merged PR${merged.total_count === 1 ? "" : "s"} upstream`,
		open.total_count > 0
			? `${open.total_count} open upstream PR${open.total_count === 1 ? "" : "s"} (${openList}) - pending review, not yet contributions`
			: `no open upstream PRs`,
		`${waveBranches} wave branch${waveBranches === 1 ? "" : "es"} on my fork - work in progress, not upstream contributions until merged`,
	];
	return `- ${t.label} (${t.upstream}): ${parts.join("; ")}`;
}

async function ownReleaseLine(repo) {
	const rel = await apiOptional(`/repos/${USER}/${repo}/releases?per_page=1`);
	if (rel === null) return `- ${repo}: repo not created yet`;
	if (rel.length === 0) return `- ${repo}: no releases yet`;
	const r = rel[0];
	const date = (r.published_at ?? r.created_at ?? "").slice(0, 10);
	return `- ${repo}: latest release ${r.tag_name} (${date})`;
}

// --- generated Open-source focus list ---
// Base notes are timeless (why the repo is a target). The lane status
// after them is derived live on every run: fork existence and branch
// count, my open/merged upstream PRs, and upstream last-push date.
// Status wording stays honest: no PRs yet means exactly that.

const FOCUS_TARGETS = [
	{ upstream: "anomalyco/opencode", note: "flagship daily driver; Windows, environment, and docs issues" },
	{ upstream: "HoangP8/tokless", note: "daily driver" },
	{ upstream: "tinyauthapp/tinyauth", note: "tiny OIDC auth server in Go" },
	{ upstream: "flock-php/flock", note: "Laravel dev environment" },
	{ upstream: "laravel/rust-framework", note: "Laravel patterns in Rust (upstream does not accept outside PRs yet)" },
	{ upstream: "lissy93/web-check", note: "TypeScript full-stack and cyber crossover" },
	{ upstream: "sqlfluff/sqlfluff", note: "SQL linting, well-run project" },
	{ upstream: "astral-sh/uv", note: "Python package manager written in Rust; daily driver" },
	{ upstream: "filamentphp/filament", note: "Laravel admin panel; the stack I ship" },
	{ upstream: "biomejs/biome", note: "Rust/TypeScript toolchain; daily driver" },
];

async function focusList() {
	const lines = [];
	let mergedTotal = 0;
	let openTotal = 0;
	const byUpstream = {};
	for (const [i, t] of FOCUS_TARGETS.entries()) {
		const forkName = t.upstream.split("/")[1];
		const merged = await searchCount(
			`author:${USER} is:pr is:merged repo:${t.upstream}`,
		);
		const open = await searchCount(
			`author:${USER} is:pr is:open repo:${t.upstream}`,
		);
		const upstreamRepo = await apiOptional(`/repos/${t.upstream}`);
		const forkRepo = await apiOptional(`/repos/${USER}/${forkName}`);
		let forkPart = "no fork yet";
		let waveBranches = 0;
		if (forkRepo) {
			const branches = await api(
				`/repos/${USER}/${forkName}/branches?per_page=100`,
			);
			waveBranches = branches.filter(
				(b) => b.name !== forkRepo.default_branch,
			).length;
			forkPart = `fork with ${waveBranches} wave branch${waveBranches === 1 ? "" : "es"}`;
		}
		const prPart =
			merged.total_count > 0 || open.total_count > 0
				? [
						merged.total_count > 0
							? `${merged.total_count} merged PR${merged.total_count === 1 ? "" : "s"} upstream`
							: null,
						open.total_count > 0
							? `${open.total_count} open upstream PR${open.total_count === 1 ? "" : "s"}`
							: null,
					]
						.filter(Boolean)
						.join(", ")
				: "no PRs by me upstream yet";
		const pushed = upstreamRepo?.pushed_at
			? `upstream last pushed ${upstreamRepo.pushed_at.slice(0, 10)}`
			: "upstream activity unknown";
		mergedTotal += merged.total_count;
		openTotal += open.total_count;
		byUpstream[t.upstream] = {
			merged: merged.total_count,
			open: open.total_count,
			openNumbers: open.items.map((x) => x.number),
			waveBranches,
			hasFork: Boolean(forkRepo),
		};
		lines.push(
			`${i + 1}. [${t.upstream}](https://github.com/${t.upstream}) - ${t.note} - live status: ${prPart}; ${forkPart}; ${pushed}`,
		);
	}
	return { text: lines.join("\n"), mergedTotal, openTotal, byUpstream };
}

// --- generated Own projects releases block ---
// Latest release per own repo from the Releases API. WarrantyLocker and
// ToolLocker always get a line (release, no releases yet, or repo not
// created yet); every other own repo appears only when it has a release.

async function ownProjectsBlock(today, ownRepos) {
	const pinned = [];
	for (const repo of ["WarrantyLocker", "ToolLocker"]) {
		pinned.push(await ownReleaseLine(repo));
	}
	const rest = [];
	for (const repo of ownRepos) {
		if (["WarrantyLocker", "ToolLocker", USER].includes(repo.name)) continue;
		const rel = await apiOptional(
			`/repos/${USER}/${repo.name}/releases?per_page=1`,
		);
		if (rel && rel.length > 0) {
			const r = rel[0];
			const date = (r.published_at ?? r.created_at ?? "").slice(0, 10);
			rest.push({
				date,
				line: `- [${repo.name}](https://github.com/${USER}/${repo.name}): latest release ${r.tag_name} (${date})`,
			});
		}
	}
	rest.sort((a, b) => b.date.localeCompare(a.date));
	return [
		`_Auto-updated ${today} from the Releases API by the daily tracker workflow._`,
		``,
		...pinned,
		...rest.map((r) => r.line),
	].join("\n");
}

// Reuses the focusList search results (byUpstream) instead of searching
// the same three upstreams a second time - that duplicate searching
// pushed the script into the search rate limit on 2026-12-19 run #5.
async function liveBlock(today, byUpstream = {}) {
	const lines = [];
	for (const t of CONTRIB_TARGETS) {
		const d = byUpstream[t.upstream];
		if (!d) {
			lines.push(await targetStatus(t));
			continue;
		}
		const openList = d.openNumbers.map((n) => `#${n}`).join(", ");
		const parts = [
			`${d.merged} merged PR${d.merged === 1 ? "" : "s"} upstream`,
			d.open > 0
				? `${d.open} open upstream PR${d.open === 1 ? "" : "s"} (${openList}) - pending review, not yet contributions`
				: `no open upstream PRs`,
			`${d.waveBranches} wave branch${d.waveBranches === 1 ? "" : "es"} on my fork - work in progress, not upstream contributions until merged`,
		];
		lines.push(`- ${t.label} (${t.upstream}): ${parts.join("; ")}`);
	}
	// Own-project releases (WarrantyLocker, ToolLocker) do NOT belong in
	// this block: it is upstream contributions only, and those lines are
	// already generated in the OWN-PROJECTS block by ownProjectsBlock.
	// Removed 2026-12-22 at Thodoris's direction.
	return [
		`_Auto-updated ${today} from live GitHub data by the daily tracker workflow. Merged upstream = contributed; open PRs and fork branches = in progress._`,
		``,
		...lines,
	].join("\n");
}

// --- generated Currently block ---
// Every line is derived live: latest release across own repos, newest
// own repo by creation date, focus-target PR totals (from focusList),
// and how many own repos carry a release. Positioning bullets (for
// example the hardware line in the README) stay outside the markers.

async function currentlyBlock(today, ownRepos, focus) {
	let latest = null;
	let releasedRepos = 0;
	for (const repo of ownRepos) {
		if (repo.name === USER) continue;
		const rel = await apiOptional(
			`/repos/${USER}/${repo.name}/releases?per_page=1`,
		);
		if (rel && rel.length > 0) {
			releasedRepos += 1;
			const r = rel[0];
			const date = (r.published_at ?? r.created_at ?? "").slice(0, 10);
			if (!latest || date > latest.date) {
				latest = { repo: repo.name, tag: r.tag_name, date };
			}
		}
	}
	const newest = ownRepos
		.filter((r) => r.name !== USER)
		.slice()
		.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))[0];
	const lines = [
		`_Auto-updated ${today} from live GitHub data by the daily tracker workflow._`,
		``,
	];
	if (latest) {
		lines.push(
			`- Latest ship: [${latest.repo} ${latest.tag}](https://github.com/${USER}/${latest.repo}/releases/tag/${latest.tag}) (${latest.date})`,
		);
	}
	if (newest) {
		const desc = newest.description ? ` - ${newest.description}` : "";
		lines.push(
			`- Newest project: [${newest.name}](https://github.com/${USER}/${newest.name})${desc} (created ${(newest.created_at ?? "").slice(0, 10)})`,
		);
	}
	lines.push(
		`- Contributing to open source across my ${FOCUS_TARGETS.length} focus targets below - ${focus.mergedTotal} merged upstream PR${focus.mergedTotal === 1 ? "" : "s"} so far, ${focus.openTotal} open upstream PR${focus.openTotal === 1 ? "" : "s"} in review; live per-target status under Open-source focus is auto-updated daily from GitHub data`,
	);
	lines.push(
		`- Building community editions of my own tools - ${ownRepos.filter((r) => r.name !== USER).length} public projects, ${releasedRepos} with releases (below)`,
	);
	return lines.join("\n");
}

// --- generated achievement summary (under the achievement table) ---
// Unlocked list and closest-next progress, derived from the same stats
// and manual flags the table uses. Manual flags appear here only as
// already-recorded facts (Quickdraw/YOLO/Sponsor); nothing is inferred
// about badge state the API cannot see.

function achievementSummary(s, manual) {
	const unlocked = [];
	if (s.mergedPrs >= 2) {
		const tier =
			s.mergedPrs >= 1024
				? "Gold"
				: s.mergedPrs >= 128
					? "Silver"
					: s.mergedPrs >= 16
						? "Bronze"
						: "Base";
		unlocked.push(`Pull Shark (${tier} - ${s.mergedPrs} merged PRs)`);
	}
	if (manual.quickdraw) unlocked.push("Quickdraw");
	if (manual.yolo) unlocked.push("YOLO");
	if (s.bestStars >= 16) unlocked.push("Starstruck");
	const hunting = [
		{ name: "Pull Shark", value: s.mergedPrs, target: nextTier(s.mergedPrs, [2, 16, 128, 1024]) },
		{ name: "Starstruck", value: s.bestStars, target: nextTier(s.bestStars, [16, 128, 512, 4096]) },
		{ name: "Pair Extraordinaire", value: manual.pair, target: nextTier(manual.pair, [1, 10, 24, 48]) },
		{ name: "Galaxy Brain", value: manual.galaxy, target: nextTier(manual.galaxy, [2, 8, 16, 32]) },
	]
		.filter((h) => h.target !== null)
		.map((h) => ({ ...h, frac: h.value / h.target }))
		.sort((a, b) => b.frac - a.frac)
		.slice(0, 3);
	const lines = [
		`- Unlocked so far: ${unlocked.length > 0 ? unlocked.join(", ") : "none yet"}`,
		`- Closest next: ${hunting.map((h) => `${h.name} - ${h.value}/${h.target}`).join("; ")}`,
	];
	return lines.join("\n");
}

// --- generated Recent activity block ---
// Latest PRs and issues authored by the user (search API, updated-desc)
// plus the latest releases across own repos. PR state is read from the
// search item itself: merged only when pull_request.merged_at is set,
// otherwise open/closed as reported - never guessed.

async function recentActivityBlock(today, ownRepos) {
	// v2 filter: only activity on active focus targets counts as profile
	// activity. PRs and issues on finished programmes (for example
	// models.dev or context-mode) no longer appear here; own-repo
	// releases always count. The PR/issue lines are capped at 5 total,
	// newest first across both kinds.
	const focusRepos = new Set(FOCUS_TARGETS.map((t) => t.upstream));
	const prs = await searchRecent(`author:${USER} is:pr`, 20);
	const issues = await searchRecent(`author:${USER} is:issue`, 20);
	const activity = [
		...prs.items.map((item) => ({ kind: "pr", item })),
		...issues.items.map((item) => ({ kind: "issue", item })),
	]
		.filter(({ item }) => focusRepos.has(repoOf(item)))
		.sort((a, b) =>
			(b.item.updated_at ?? "").localeCompare(a.item.updated_at ?? ""),
		)
		.slice(0, 5);
	const releases = [];
	for (const repo of ownRepos) {
		if (repo.name === USER) continue;
		const rel = await apiOptional(
			`/repos/${USER}/${repo.name}/releases?per_page=100`,
		);
		if (rel) {
			for (const r of rel) {
				releases.push({
					repo: repo.name,
					tag: r.tag_name,
					date: (r.published_at ?? r.created_at ?? "").slice(0, 10),
				});
			}
		}
	}
	releases.sort((a, b) => b.date.localeCompare(a.date));
	const lines = [
		`_Auto-updated ${today} from live GitHub data by the daily tracker workflow._`,
		``,
	];
	for (const { kind, item } of activity) {
		if (kind === "pr") {
			const state = item.pull_request?.merged_at
				? "merged"
				: item.state === "open"
					? "open"
					: "closed";
			const date = (item.pull_request?.merged_at ?? item.updated_at ?? "").slice(0, 10);
			lines.push(
				`- PR [${repoOf(item)}#${item.number}](${item.html_url}) - ${cleanTitle(item.title)} (${state}, ${date})`,
			);
		} else {
			const date = (item.updated_at ?? "").slice(0, 10);
			lines.push(
				`- Issue [${repoOf(item)}#${item.number}](${item.html_url}) - ${cleanTitle(item.title)} (${item.state}, ${date})`,
			);
		}
	}
	for (const r of releases.slice(0, 3)) {
		lines.push(
			`- Release [${r.repo} ${r.tag}](https://github.com/${USER}/${r.repo}/releases/tag/${r.tag}) (${r.date})`,
		);
	}
	return { text: lines.join("\n"), releasesTotal: releases.length };
}

// --- pre-commit validation (v2) ---
// Runs on the fully regenerated README string BEFORE it is written to
// disk. The workflow commits whatever the script leaves in the working
// tree, so throwing here is what stops a bad README from being
// committed: marker pairs, the hyphens-only rule, and local asset
// references are all checked, and any violation fails the run.

const MARKER_PAIRS = [
	"CURRENTLY",
	"FOCUS-LIST",
	"LIVE-CONTRIBUTIONS",
	"OWN-PROJECTS",
	"ACHIEVEMENT-TABLE",
	"ACHIEVEMENT-SUMMARY",
	"RECENT-ACTIVITY",
];

async function validateReadme(text) {
	const problems = [];
	for (const name of MARKER_PAIRS) {
		const startCount = text.split(`<!-- ${name}:START -->`).length - 1;
		const endCount = text.split(`<!-- ${name}:END -->`).length - 1;
		if (startCount !== 1 || endCount !== 1) {
			problems.push(
				`marker pair ${name}: found ${startCount} START and ${endCount} END, expected exactly 1 each`,
			);
		}
	}
	const emDashCount = (text.match(/\u2014/g) ?? []).length;
	if (emDashCount > 0) {
		problems.push(`found ${emDashCount} em dash(es); profile rule is hyphens only`);
	}
	const assetRefs = new Set();
	for (const m of text.matchAll(/(?:src|srcset)="([^"]+)"/g)) {
		for (const ref of m[1].split(",")) {
			const path = ref.trim().split(/\s+/)[0];
			if (path.startsWith("assets/")) assetRefs.add(path);
		}
	}
	for (const ref of assetRefs) {
		try {
			await access(ref);
		} catch {
			problems.push(`local asset reference does not exist: ${ref}`);
		}
	}
	if (problems.length > 0) {
		throw new Error(
			`pre-commit validation failed, README not written:\n- ${problems.join("\n- ")}`,
		);
	}
	console.log(
		`pre-commit validation passed: ${MARKER_PAIRS.length} marker pairs, 0 em dashes, ${assetRefs.size} local assets present`,
	);
}

// --- gather ---

const user = await api(`/users/${USER}`);
const repos = await api(`/users/${USER}/repos?per_page=100&type=owner`);
const own = repos.filter((r) => !r.fork);
const forks = repos.length - own.length;
const totalStars = own.reduce((sum, r) => sum + r.stargazers_count, 0);
const bestStars = own.reduce((max, r) => Math.max(max, r.stargazers_count), 0);

const search = await api(
	`/search/issues?q=${encodeURIComponent(`author:${USER} is:pr is:merged`)}&per_page=100`,
);
const mergedPrs = search.total_count;
const externalPrs = search.items.filter((item) => {
	const owner = item.repository_url.split("/repos/")[1]?.split("/")[0];
	return owner !== USER;
}).length;

const stats = {
	publicRepos: user.public_repos,
	totalStars,
	followers: user.followers,
	mergedPrs,
	externalPrs,
	forks,
	bestStars,
};

// Languages: aggregate bytes across own (non-fork) repos.
const langTotals = new Map();
for (const repo of own) {
	const langs = await api(`/repos/${USER}/${repo.name}/languages`);
	for (const [name, bytes] of Object.entries(langs)) {
		langTotals.set(name, (langTotals.get(name) ?? 0) + bytes);
	}
}
const sortedLangs = [...langTotals.entries()].sort((a, b) => b[1] - a[1]);
const topLangs = sortedLangs.slice(0, 7);
const otherBytes = sortedLangs.slice(7).reduce((sum, [, b]) => sum + b, 0);
if (otherBytes > 0) topLangs.push(["Other", otherBytes]);

const manual = JSON.parse(await readFile("assets/tracker-manual.json", "utf8"));
const today = new Date().toISOString().slice(0, 10);

// Finishing Touch proxy the API can actually prove: merged PRs authored
// by the user in repositories owned by the github org.
const finishingSearch = await searchCount(
	`author:${USER} is:pr is:merged org:github`,
);
const finishing = finishingSearch.total_count;

// Focus list is computed once and reused for the Currently totals.
const focusData = await focusList();

// Metrics + Recent activity inputs.
const openPrsSearch = await searchCount(`author:${USER} is:pr is:open`);
const issuesSearch = await searchCount(`author:${USER} is:issue`);
const recentData = await recentActivityBlock(today, own);
const metrics = {
	mergedPrs: stats.mergedPrs,
	externalPrs: stats.externalPrs,
	openPrs: openPrsSearch.total_count,
	issuesAuthored: issuesSearch.total_count,
	releasesTotal: recentData.releasesTotal,
	following: user.following ?? 0,
};

// --- write cards ---

for (const theme of ["dark", "light"]) {
	await writeFile(`assets/achievement-card-${theme}.svg`, achievementCard(theme, stats, today));
	await writeFile(`assets/stats-card-${theme}.svg`, statsCard(theme, stats, today));
	await writeFile(`assets/languages-card-${theme}.svg`, languagesCard(theme, topLangs, today));
	await writeFile(`assets/metrics-card-${theme}.svg`, metricsCard(theme, metrics, today));
}

// --- rewrite the README table between markers + card alt text ---

let readme = await readFile("README.md", "utf8");
const startMarker = "<!-- ACHIEVEMENT-TABLE:START -->";
const endMarker = "<!-- ACHIEVEMENT-TABLE:END -->";
if (!readme.includes(startMarker) || !readme.includes(endMarker)) {
	throw new Error("achievement table markers missing from README.md");
}
const TABLE_HEADER = `| Achievement | How to earn | Tiers | Status |
| --- | --- | --- | --- |`;
readme = readme.replace(
	new RegExp(`${startMarker}[\\s\\S]*?${endMarker}`),
	`${startMarker}\n${TABLE_HEADER}\n${tableRows(stats, manual, finishing)}\n${endMarker}`,
);
const achSumStart = "<!-- ACHIEVEMENT-SUMMARY:START -->";
const achSumEnd = "<!-- ACHIEVEMENT-SUMMARY:END -->";
if (!readme.includes(achSumStart) || !readme.includes(achSumEnd)) {
	throw new Error("achievement summary markers missing from README.md");
}
readme = readme.replace(
	new RegExp(`${achSumStart}[\\s\\S]*?${achSumEnd}`),
	`${achSumStart}\n${achievementSummary(stats, manual)}\n${achSumEnd}`,
);
const curStart = "<!-- CURRENTLY:START -->";
const curEnd = "<!-- CURRENTLY:END -->";
if (!readme.includes(curStart) || !readme.includes(curEnd)) {
	throw new Error("currently markers missing from README.md");
}
readme = readme.replace(
	new RegExp(`${curStart}[\\s\\S]*?${curEnd}`),
	`${curStart}\n${await currentlyBlock(today, own, focusData)}\n${curEnd}`,
);
readme = readme.replace(
	/Achievement hunt progress: Pull Shark [^"]*/,
	`Achievement hunt progress: Pull Shark ${stats.mergedPrs}/16, Starstruck ${stats.bestStars}/16, external merged PRs ${stats.externalPrs}/100`,
);
const liveStart = "<!-- LIVE-CONTRIBUTIONS:START -->";
const liveEnd = "<!-- LIVE-CONTRIBUTIONS:END -->";
if (!readme.includes(liveStart) || !readme.includes(liveEnd)) {
	throw new Error("live contributions markers missing from README.md");
}
const block = await liveBlock(today, focusData.byUpstream);
readme = readme.replace(
	new RegExp(`${liveStart}[\\s\\S]*?${liveEnd}`),
	`${liveStart}\n${block}\n${liveEnd}`,
);
const focusStart = "<!-- FOCUS-LIST:START -->";
const focusEnd = "<!-- FOCUS-LIST:END -->";
if (!readme.includes(focusStart) || !readme.includes(focusEnd)) {
	throw new Error("focus list markers missing from README.md");
}
readme = readme.replace(
	new RegExp(`${focusStart}[\\s\\S]*?${focusEnd}`),
	`${focusStart}\n${focusData.text}\n${focusEnd}`,
);
const recentStart = "<!-- RECENT-ACTIVITY:START -->";
const recentEnd = "<!-- RECENT-ACTIVITY:END -->";
if (!readme.includes(recentStart) || !readme.includes(recentEnd)) {
	throw new Error("recent activity markers missing from README.md");
}
readme = readme.replace(
	new RegExp(`${recentStart}[\\s\\S]*?${recentEnd}`),
	`${recentStart}\n${recentData.text}\n${recentEnd}`,
);
const ownStart = "<!-- OWN-PROJECTS:START -->";
const ownEnd = "<!-- OWN-PROJECTS:END -->";
if (!readme.includes(ownStart) || !readme.includes(ownEnd)) {
	throw new Error("own projects markers missing from README.md");
}
readme = readme.replace(
	new RegExp(`${ownStart}[\\s\\S]*?${ownEnd}`),
	`${ownStart}\n${await ownProjectsBlock(today, own)}\n${ownEnd}`,
);
await validateReadme(readme);
await writeFile("README.md", readme);

console.log(JSON.stringify({ ...stats, today }));
