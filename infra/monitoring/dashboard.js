// Reads the public.monitoring_* views through Supabase's REST API and draws them. Every number on the
// page comes from a view. A view that cannot be read shows its error, never a stand-in value.
(() => {
  "use strict";

  const REFRESH_MS = 60_000;
  const REQUEST_TIMEOUT_MS = 15_000;
  /** Same limit as `current_status` in monitoring.sql. */
  const STALE_MS = 15 * 60_000;
  const DAYS = 14;
  const DAY_MS = 86_400_000;
  const SERVICES = [
    { id: "site", name: "Site" },
    { id: "faucet", name: "Faucet" },
    { id: "watcher", name: "Room watcher" },
  ];
  const COLORS = {
    human: "var(--human)",
    bot: "var(--bot)",
    round: "var(--crate)",
    noRound: "var(--crate-dim)",
    p50: "var(--chalk)",
    p95: "var(--p95)",
    bad: "var(--alarm)",
  };

  const $ = (id) => document.getElementById(id);
  const tooltip = $("tooltip");

  // ---------------------------------------------------------------------------
  // Formatting
  // ---------------------------------------------------------------------------
  const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });
  const upToTwo = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
  const dayFormat = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

  const formatMs = (ms) => {
    if (ms === null) return "no data";
    return ms < 1000 ? `${whole.format(ms)} ms` : `${upToTwo.format(ms / 1000)} s`;
  };
  const formatPct = (pct) => (pct === null ? "no data" : `${upToTwo.format(pct)}%`);
  const formatTime = (date) => new Date(date).toISOString().slice(11, 16);
  const formatDay = (day) => dayFormat.format(new Date(`${day}T00:00:00Z`));
  const formatHour = (row) => `${formatTime(row.hour)} UTC`;
  const count = (n, one, many = `${one}s`) => `${whole.format(n)} ${n === 1 ? one : many}`;

  function formatAge(date) {
    const minutes = Math.max(0, Math.round((Date.now() - new Date(date)) / 60_000));
    if (minutes === 0) return "less than a minute ago";
    if (minutes < 120) return `${count(minutes, "minute")} ago`;
    const hours = Math.round(minutes / 60);
    return hours < 48 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`;
  }

  // ---------------------------------------------------------------------------
  // DOM helpers. Text always goes in as text, never as markup.
  // ---------------------------------------------------------------------------
  function el(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children.filter((child) => child !== null));
    return node;
  }

  function svg(tag, attributes = {}, ...children) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  }

  function key(color, line = false) {
    const node = el("span", { class: line ? "key key-line" : "key" });
    node.style[line ? "borderColor" : "background"] = color;
    return node;
  }

  const legend = (entries, line = false) =>
    el("ul", { class: "legend" }, ...entries.map((e) => el("li", {}, key(e.color, line), e.label)));

  function dataTable(columns, rows, caption) {
    return el(
      "details",
      { "data-details": caption },
      el("summary", {}, "Show the numbers"),
      el(
        "div",
        { class: "scroll", tabindex: "0", role: "group", "aria-label": caption },
        el(
          "table",
          {},
          el("caption", { class: "sr-only" }, caption),
          el("thead", {}, el("tr", {}, ...columns.map((c) => el("th", { scope: "col" }, c.label)))),
          el(
            "tbody",
            {},
            ...rows.map((row) =>
              el("tr", {}, ...columns.map((c) => el("td", {}, String(c.value(row))))),
            ),
          ),
        ),
      ),
    );
  }

  /** Swaps the content of a block, but keeps its number table open and the keyboard focus in place. */
  function fill(target, ...children) {
    const open = target.querySelector("details")?.open ?? false;
    const focusables = () => [...target.querySelectorAll("[tabindex], summary")];
    const focused = focusables().indexOf(document.activeElement);
    target.replaceChildren(...children);
    const details = target.querySelector("details");
    if (details) details.open = open;
    if (focused >= 0) focusables()[focused]?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------------------
  // Charts. One plot is one tab stop: hover, touch or the arrow keys pick a position.
  // ---------------------------------------------------------------------------
  function hideTooltip() {
    tooltip.hidden = true;
    for (const node of document.querySelectorAll(".cursor.on")) node.classList.remove("on");
  }

  function showTooltip(anchor, title, lines) {
    tooltip.replaceChildren(
      el("p", {}, title),
      ...lines.map((line) =>
        el(
          "div",
          {},
          line.color ? key(line.color, true) : null,
          el("b", {}, line.value),
          line.label,
        ),
      ),
    );
    tooltip.hidden = false;
    const box = tooltip.getBoundingClientRect();
    const left = anchor.left + anchor.width / 2 - box.width / 2;
    tooltip.style.left = `${Math.max(8, Math.min(left, document.documentElement.clientWidth - box.width - 8))}px`;
    const above = anchor.top - box.height - 8;
    tooltip.style.top = `${above >= 8 ? above : anchor.bottom + 8}px`;
  }

  /**
   * @param label      what the chart shows, for screen readers
   * @param rows       one entry per position, left to right
   * @param draw       (width) => { node, slots: [{ x, width }], height }
   * @param describe   (row) => { title, lines: [{ value, label, color? }] }
   */
  function plot(label, rows, draw, describe) {
    const node = el("div", {
      class: "plot",
      tabindex: "0",
      role: "group",
      "aria-roledescription": "chart",
      "aria-label": `${label}. Use the left and right arrow keys to read the values.`,
    });
    let slots = [];
    let cursors = [];
    let active = -1;

    const render = (width) => {
      const drawn = draw(width);
      slots = drawn.slots;
      cursors = slots.map((slot) =>
        svg("rect", { class: "cursor", x: slot.x, y: 0, width: slot.width, height: drawn.height }),
      );
      drawn.node.prepend(...cursors);
      drawn.node.setAttribute("aria-hidden", "true");
      node.replaceChildren(drawn.node);
    };

    const select = (index, announce) => {
      hideTooltip();
      active = index;
      const { title, lines } = describe(rows[index]);
      cursors[index].classList.add("on");
      showTooltip(cursors[index].getBoundingClientRect(), title, lines);
      if (announce) {
        $("announce").textContent =
          `${title}: ${lines.map((l) => `${l.value} ${l.label}`).join(", ")}`;
      }
    };

    const point = (event) => {
      const x = event.clientX - node.getBoundingClientRect().left;
      const index = slots.findIndex((slot) => x >= slot.x && x < slot.x + slot.width);
      if (index < 0) hideTooltip();
      else if (index !== active || tooltip.hidden) select(index, false);
    };
    node.addEventListener("pointermove", point);
    node.addEventListener("pointerdown", point);
    node.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "touch") hideTooltip();
    });
    node.addEventListener("blur", hideTooltip);
    node.addEventListener("keydown", (event) => {
      const last = rows.length - 1;
      const from = active < 0 ? last + 1 : active;
      const target = {
        ArrowLeft: Math.max(0, from - 1),
        ArrowRight: Math.min(last, active < 0 ? last : active + 1),
        Home: 0,
        End: last,
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      select(target, true);
    });

    let lastWidth = 0;
    new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      // Too narrow for any phone: the page is being hidden or printed, not read.
      if (width < 100 || width === lastWidth) return;
      lastWidth = width;
      hideTooltip();
      render(width);
    }).observe(node);
    return node;
  }

  /** The next round number at or above `max` that also splits into two even halves. */
  function niceMax(max, floor) {
    const value = Math.max(max, floor);
    const power = 10 ** Math.floor(Math.log10(value));
    return [1, 2, 4, 6, 8, 10].map((step) => step * power).find((step) => step >= value * 0.999);
  }

  const HEIGHT = 190;
  const TOP = 22;
  const BOTTOM = 24;
  const PLOT_HEIGHT = HEIGHT - TOP - BOTTOM;

  function frame(width, max, format, left) {
    const y = (value) => TOP + PLOT_HEIGHT * (1 - value / max);
    const node = svg("svg", { viewBox: `0 0 ${width} ${HEIGHT}`, height: HEIGHT });
    for (const tick of [0, max / 2, max]) {
      const at = Math.round(y(tick)) + 0.5;
      const label = svg("text", { x: left - 8, y: at + 4, "text-anchor": "end" });
      label.textContent = format(tick);
      node.append(svg("line", { class: "grid", x1: left, x2: width, y1: at, y2: at }), label);
    }
    return { node, y };
  }

  /** Writes the first, last and some middle labels, as many as fit. */
  function axisLabels(node, slots, labels, left, width) {
    const step = Math.ceil((labels.length * 58) / (width - left));
    for (let i = labels.length - 1; i >= 0; i -= step) {
      const middle = slots[i].x + slots[i].width / 2;
      if (middle < 24) continue;
      const isLast = i === labels.length - 1;
      const text = svg("text", {
        x: isLast ? width : middle,
        y: HEIGHT - 5,
        "text-anchor": isLast ? "end" : "middle",
      });
      text.textContent = labels[i];
      node.append(text);
    }
  }

  const roundedTop = (x, y, width, height) => {
    const r = Math.min(4, width / 2, height);
    return `M${x},${y + height}v${r - height}q0,${-r} ${r},${-r}h${width - 2 * r}q${r},0 ${r},${r}v${height - r}z`;
  };

  /** Stacked columns. `rows[i].data` is null on a day without data. */
  function columns({ label, rows, series, format, floor, describe }) {
    const total = (row) => series.reduce((sum, s) => sum + s.value(row.data), 0);
    const known = rows.filter((row) => row.data !== null);
    const max = niceMax(Math.max(0, ...known.map(total)), floor);
    const draw = (width) => {
      const left = 44;
      const { node, y } = frame(width, max, format, left);
      const slotWidth = (width - left) / rows.length;
      const slots = rows.map((_, i) => ({ x: left + i * slotWidth, width: slotWidth }));
      const barWidth = Math.min(24, slotWidth - 4);
      rows.forEach((row, i) => {
        if (row.data === null) return;
        const x = slots[i].x + (slotWidth - barWidth) / 2;
        const sum = total(row);
        if (sum === 0) {
          node.append(svg("line", { class: "zero", x1: x, x2: x + barWidth, y1: y(0), y2: y(0) }));
          return;
        }
        const parts = series.filter((s) => s.value(row.data) > 0);
        let base = 0;
        parts.forEach((s, index) => {
          const value = s.value(row.data);
          const gap = index > 0 ? 2 : 0;
          const top = y(base + value);
          const height = Math.max(1, y(base) - gap - top);
          node.append(
            index === parts.length - 1
              ? svg("path", { d: roundedTop(x, top, barWidth, height), style: `fill:${s.color}` })
              : svg("rect", { x, y: top, width: barWidth, height, style: `fill:${s.color}` }),
          );
          base += value;
        });
        // The latest value is written on its column, unless the text would run into a taller neighbour.
        const before = rows[i - 1];
        const fits = format(sum).length * 7 <= slotWidth || !before?.data || total(before) <= sum;
        if (row === known.at(-1) && fits) {
          const text = svg("text", {
            class: "value",
            x: Math.min(x + barWidth / 2, width - format(sum).length * 4),
            y: y(sum) - 6,
            "text-anchor": "middle",
          });
          text.textContent = format(sum);
          node.append(text);
        }
      });
      axisLabels(
        node,
        slots,
        rows.map((row) => formatDay(row.day)),
        left,
        width,
      );
      return { node, slots, height: HEIGHT - BOTTOM };
    };
    return plot(label, rows, draw, (row) => ({
      title: formatDay(row.day),
      lines: row.data === null ? [{ value: "No data", label: "" }] : describe(row.data),
    }));
  }

  /** p50 and p95 per hour. A line breaks at hours without data; a lone hour is a dot. */
  function percentiles({ label, rows, p50, p95, max }) {
    const lines = [
      { value: p95, color: COLORS.p95 },
      { value: p50, color: COLORS.p50 },
    ];
    const draw = (width) => {
      const left = 52;
      const { node, y } = frame(width, max, formatMs, left);
      const slotWidth = (width - left) / rows.length;
      const slots = rows.map((_, i) => ({ x: left + i * slotWidth, width: slotWidth }));
      const x = (i) => slots[i].x + slotWidth / 2;
      const last = rows.findLastIndex((row) => row[p50] !== null);
      for (const line of lines) {
        const known = (i) => rows[i] !== undefined && rows[i][line.value] !== null;
        let path = "";
        rows.forEach((row, i) => {
          if (!known(i)) return;
          path += `${known(i - 1) ? "L" : "M"}${x(i)},${y(row[line.value])}`;
          if (i === last || (!known(i - 1) && !known(i + 1))) {
            node.append(
              svg("circle", {
                cx: x(i),
                cy: y(row[line.value]),
                r: 4,
                style: `fill:${line.color};stroke:var(--ink);stroke-width:2`,
              }),
            );
          }
        });
        node.prepend(
          svg("path", {
            d: path || "M0,0",
            style: `fill:none;stroke:${line.color};stroke-width:2;stroke-linejoin:round`,
          }),
        );
      }
      axisLabels(
        node,
        slots,
        rows.map((row) => formatTime(row.hour)),
        left,
        width,
      );
      return { node, slots, height: HEIGHT - BOTTOM };
    };
    return plot(label, rows, draw, (row) => ({
      title: formatHour(row),
      lines:
        row[p50] === null
          ? [{ value: "No data", label: "" }]
          : [
              { value: formatMs(row[p50]), label: "p50", color: COLORS.p50 },
              { value: formatMs(row[p95]), label: "p95", color: COLORS.p95 },
            ],
    }));
  }

  /** One crate per hour. A failed hour is taller and red, an hour without checks is an outline. */
  function strip(name, rows) {
    const draw = (width) => {
      const height = 36;
      const node = svg("svg", { viewBox: `0 0 ${width} ${height}`, height });
      const slotWidth = width / rows.length;
      const slots = rows.map((_, i) => ({ x: i * slotWidth, width: slotWidth }));
      rows.forEach((row, i) => {
        const x = slots[i].x + 1;
        const w = slotWidth - 2;
        if (row.checks === 0) {
          node.append(
            svg("rect", {
              x: x + 0.75,
              y: 16.75,
              width: w - 1.5,
              height: 14.5,
              style: "fill:none;stroke:var(--crate-dim);stroke-width:1.5",
            }),
          );
        } else {
          const failed = row.failed_checks > 0;
          node.append(
            svg("rect", {
              x,
              y: failed ? 2 : 16,
              width: w,
              height: failed ? 30 : 16,
              rx: 2,
              style: `fill:${failed ? COLORS.bad : COLORS.round}`,
            }),
          );
        }
      });
      node.append(svg("line", { class: "grid", x1: 0, x2: width, y1: 34.5, y2: 34.5 }));
      return { node, slots, height };
    };
    return plot(`${name}, checks per hour over the last 24 hours`, rows, draw, (row) => ({
      title: formatHour(row),
      lines:
        row.checks === 0
          ? [{ value: "No checks", label: "" }]
          : [{ value: `${row.failed_checks} of ${row.checks}`, label: "checks failed" }],
    }));
  }

  // ---------------------------------------------------------------------------
  // Reading the views
  // ---------------------------------------------------------------------------
  class ViewError extends Error {}

  /** Returns the problem with config.js, or null. */
  function configProblem(config) {
    if (!config?.supabaseUrl || !config?.publishableKey) {
      return "Copy config.example.js to config.js in this folder and fill in the project URL and the publishable key. Then reload.";
    }
    if (
      !/^https?:\/\//.test(config.supabaseUrl) ||
      config.supabaseUrl.includes("your-project-ref")
    ) {
      return "config.js still has the example project URL. Put in the URL of the Supabase project and reload.";
    }
    let role = null;
    try {
      const payload = config.publishableKey.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      role = JSON.parse(atob(payload)).role;
    } catch {
      // Not a JWT, so it is one of the newer keys.
    }
    if (config.publishableKey.startsWith("sb_secret_") || role === "service_role") {
      return "config.js holds a secret key, and everyone who opens this page can read it. Nothing was requested with it. Replace it with the publishable key, and rotate the secret key if this page was online.";
    }
    return null;
  }

  async function readView(config, view, query) {
    const url = `${config.supabaseUrl.replace(/\/+$/, "")}/rest/v1/${view}?select=*${query}`;
    let response;
    try {
      response = await fetch(url, {
        headers: { apikey: config.publishableKey },
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ViewError(
        error.name === "TimeoutError"
          ? `The database did not answer within ${REQUEST_TIMEOUT_MS / 1000} seconds.`
          : "The database could not be reached. Check the network and the project URL in config.js.",
      );
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (response.status === 401) {
        throw new ViewError(
          "The database refused the key (HTTP 401). Check publishableKey in config.js.",
        );
      }
      if (response.status === 404) {
        throw new ViewError(
          `The view ${view} does not exist yet (HTTP 404). Apply apps/services/supabase/views/monitoring.sql.`,
        );
      }
      const reason = typeof body?.message === "string" ? `: ${body.message}` : ".";
      throw new ViewError(`The database answered with HTTP ${response.status}${reason}`);
    }
    const rows = await response.json().catch(() => null);
    if (!Array.isArray(rows)) throw new ViewError(`The answer for ${view} is not a list of rows.`);
    return rows;
  }

  function lastDays() {
    const today = Date.now();
    return Array.from({ length: DAYS }, (_, i) =>
      new Date(today - (DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10),
    );
  }

  const VIEWS = {
    uptime: ["monitoring_service_uptime", () => ""],
    bots: ["monitoring_bot_seats", () => ""],
    hourly: ["monitoring_checks_hourly", () => "&order=hour.asc"],
    rooms: ["monitoring_rooms_daily", (from) => `&day=gte.${from}&order=day.asc`],
    seats: ["monitoring_seats_daily", (from) => `&day=gte.${from}&order=day.asc`],
    latency: ["monitoring_latency_daily", (from) => `&day=gte.${from}&order=day.asc`],
    errors: ["monitoring_errors_daily", (from) => `&day=gte.${from}&order=day.asc`],
  };

  // ---------------------------------------------------------------------------
  // Sections. `data[name]` is { rows } or { error }.
  // ---------------------------------------------------------------------------
  const message = (text, isError = false) =>
    el("p", { class: isError ? "state error" : "state" }, text);
  const failure = (what, error) => message(`Could not load ${what}. ${error}`, true);

  const ICONS = {
    up: { path: "M4 10.5l4 4 8-9", color: "var(--mint)" },
    down: { path: "M5 5l10 10M15 5L5 15", color: "var(--alarm)" },
    unknown: { path: "M4 10h12", color: "var(--chalk-muted)" },
  };

  function status(kind, text) {
    const icon = svg("svg", { viewBox: "0 0 20 20", "aria-hidden": "true" });
    icon.append(
      svg("path", {
        d: ICONS[kind].path,
        style: `fill:none;stroke:${ICONS[kind].color};stroke-width:3`,
      }),
    );
    return el("p", { class: "status" }, icon, text);
  }

  const FAILURES = {
    timeout: "No answer within 20 seconds",
    network_error: "The connection failed",
    not_ok: "It answered, but not with an OK",
    no_result: "The last check gave no result",
  };

  function serviceDetail(row) {
    if (row.last_checked_at === null) return "Not checked yet";
    if (row.current_status === "down") {
      return row.last_failure === "http_status"
        ? `It answered with HTTP ${row.last_http_status}`
        : FAILURES[row.last_failure];
    }
    if (row.current_status === "unknown" && row.last_failure !== "no_result") {
      return `Last check ${formatAge(row.last_checked_at)}`;
    }
    if (row.last_failure === "no_result") return FAILURES.no_result;
    const lag = row.last_watcher_lag_ms;
    return `Answered in ${formatMs(row.last_response_ms)}${lag === null ? "" : `, ${formatMs(lag)} behind the chain`}`;
  }

  function uptimeFigure(pct, checks, period) {
    return el(
      "p",
      { class: "figure" },
      el("b", {}, pct === null ? "No data" : formatPct(pct)),
      el("span", { class: "sub" }, checks === 0 ? period : `${period}, ${count(checks, "check")}`),
    );
  }

  const STATUS_WORDS = { up: "Up", down: "Down", unknown: "Unknown" };

  function botsRow({ rows, error }) {
    const name = el("h3", {}, "Bots");
    if (error)
      return el(
        "div",
        { class: "service" },
        name,
        el("div", { class: "wide" }, failure("the bots", error)),
      );
    const [bots] = rows;
    const seen = `${whole.format(bots.rounds_with_bots_24h)} of ${count(bots.rounds_24h, "round")} in the last 24 hours had bot seats.`;
    const [kind, word, text] = {
      up: ["up", "Up", seen],
      no_bots: ["down", "Missing", seen],
      no_rounds: ["unknown", "No rounds", "Nobody started a round in the last 24 hours."],
      unknown: [
        "unknown",
        "Unknown",
        "Rounds are recorded by the room watcher, which is not up right now.",
      ],
    }[bots.current_status];
    const last =
      bots.last_round_with_bots_at === null
        ? "No round with bots is on record."
        : `The last one started ${formatAge(bots.last_round_with_bots_at)}.`;
    return el(
      "div",
      { class: "service" },
      el("div", { class: "who" }, name, status(kind, word)),
      el(
        "p",
        { class: "sub wide" },
        `${text} ${last} Bots run in the player's page, so this is read from the rounds.`,
      ),
    );
  }

  function drawServices(data) {
    const target = $("services");
    if (data.uptime.error) {
      fill(target, failure("the service checks", data.uptime.error), botsRow(data.bots));
      return;
    }
    const rows = SERVICES.map(({ id, name }) => {
      const row = data.uptime.rows.find((r) => r.service === id);
      const hours = data.hourly.rows?.filter((r) => r.service === id) ?? [];
      return el(
        "div",
        { class: "service" },
        el(
          "div",
          { class: "who" },
          el("h3", {}, name),
          status(row.current_status, STATUS_WORDS[row.current_status]),
          el("p", { class: "sub" }, serviceDetail(row)),
        ),
        el(
          "div",
          { class: "strip" },
          data.hourly.error ? failure("the hourly checks", data.hourly.error) : strip(name, hours),
        ),
        uptimeFigure(row.uptime_24h_pct, row.checks_24h, "24 hours"),
        uptimeFigure(row.uptime_14d_pct, row.checks_14d, "14 days"),
      );
    });
    fill(target, ...rows, botsRow(data.bots));
  }

  function byDay(rows, value = (row) => row) {
    return lastDays().map((day) => {
      const row = rows.find((r) => r.day === day);
      return { day, data: row === undefined ? null : value(row) };
    });
  }

  function drawBlock(name, what, view, empty, render) {
    const body = document.querySelector(`[data-block="${name}"] [data-body]`);
    if (view.error) fill(body, failure(what, view.error));
    else if (view.rows.length === 0) fill(body, message(empty));
    else fill(body, ...render(view.rows));
  }

  function drawRooms({ rooms, seats }) {
    drawBlock(
      "rooms",
      "the rooms",
      rooms,
      "The watcher has not recorded a room in the last 14 days.",
      (rows) => {
        const series = [
          { label: "Became a round", color: COLORS.round, value: (r) => r.rounds },
          { label: "No round", color: COLORS.noRound, value: (r) => r.rooms_without_round },
        ];
        return [
          legend(series),
          columns({
            label: "Rooms per day over the last 14 days",
            rows: byDay(rows),
            series,
            format: (n) => whole.format(n),
            floor: 4,
            describe: (r) => [
              { value: whole.format(r.rounds), label: "became a round", color: COLORS.round },
              {
                value: whole.format(r.rooms_without_round),
                label: "no round",
                color: COLORS.noRound,
              },
            ],
          }),
          dataTable(
            [
              { label: "Day", value: (r) => formatDay(r.day) },
              { label: "Rooms", value: (r) => r.rooms },
              { label: "Rounds", value: (r) => r.rounds },
              { label: "Settled", value: (r) => r.rounds_settled },
            ],
            rows.toReversed(),
            "Rooms per day",
          ),
        ];
      },
    );
    drawBlock(
      "seats",
      "the seats",
      seats,
      "The watcher has not recorded a round in the last 14 days.",
      (rows) => {
        const series = [
          { label: "Humans", color: COLORS.human, value: (r) => r.human_seats },
          { label: "Bots", color: COLORS.bot, value: (r) => r.bot_seats },
        ];
        return [
          legend(series),
          columns({
            label: "Human and bot seats per day over the last 14 days",
            rows: byDay(rows),
            series,
            format: (n) => whole.format(n),
            floor: 4,
            describe: (r) => [
              { value: whole.format(r.human_seats), label: "human seats", color: COLORS.human },
              { value: whole.format(r.bot_seats), label: "bot seats", color: COLORS.bot },
            ],
          }),
          dataTable(
            [
              { label: "Day", value: (r) => formatDay(r.day) },
              { label: "Humans", value: (r) => r.human_seats },
              { label: "Bots", value: (r) => r.bot_seats },
              { label: "Share of bots", value: (r) => formatPct(r.bot_seats_pct) },
            ],
            rows.toReversed(),
            "Human and bot seats per day",
          ),
        ];
      },
    );
  }

  function drawLatency({ hourly, latency }) {
    const target = $("latency");
    if (hourly.error) {
      fill(target, failure("the response times", hourly.error));
    } else {
      const panels = [
        ...SERVICES.map(({ id, name }) => ({
          id,
          name,
          p50: "response_p50_ms",
          p95: "response_p95_ms",
        })),
        {
          id: "watcher",
          name: "Watcher lag",
          p50: "watcher_lag_p50_ms",
          p95: "watcher_lag_p95_ms",
        },
      ];
      const highest = (field) => Math.max(0, ...hourly.rows.map((r) => r[field] ?? 0));
      const articles = panels.map((panel) => {
        const rows = hourly.rows.filter((r) => r.service === panel.id);
        const latest = rows.findLast((r) => r[panel.p50] !== null);
        const head = el("h3", {}, panel.name);
        if (latest === undefined)
          return el("article", {}, head, message("No answers in the last 24 hours."));
        return el(
          "article",
          {},
          head,
          legend(
            [
              { label: `p50 ${formatMs(latest[panel.p50])}`, color: COLORS.p50 },
              { label: `p95 ${formatMs(latest[panel.p95])}`, color: COLORS.p95 },
            ],
            true,
          ),
          percentiles({
            label: `${panel.name}, p50 and p95 per hour over the last 24 hours`,
            rows,
            p50: panel.p50,
            p95: panel.p95,
            // The three response times share one scale, so their heights compare.
            max: niceMax(highest(panel.p95), 100),
          }),
        );
      });
      fill(target, ...articles);
    }

    const table = $("latency-table");
    if (latency.error) fill(table, failure("the daily response times", latency.error));
    else if (latency.rows.length === 0) fill(table);
    else {
      const names = Object.fromEntries(SERVICES.map((s) => [s.id, s.name]));
      const lines = latency.rows
        .toReversed()
        .flatMap((r) => [
          {
            day: r.day,
            what: names[r.service],
            n: r.response_samples,
            p50: r.response_p50_ms,
            p95: r.response_p95_ms,
          },
          ...(r.service === "watcher"
            ? [
                {
                  day: r.day,
                  what: "Watcher lag",
                  n: r.watcher_lag_samples,
                  p50: r.watcher_lag_p50_ms,
                  p95: r.watcher_lag_p95_ms,
                },
              ]
            : []),
        ]);
      fill(
        table,
        dataTable(
          [
            { label: "Day", value: (r) => formatDay(r.day) },
            { label: "What", value: (r) => r.what },
            { label: "p50", value: (r) => formatMs(r.p50) },
            { label: "p95", value: (r) => formatMs(r.p95) },
            { label: "Answers", value: (r) => r.n },
          ],
          lines,
          "Response time and watcher lag per day",
        ),
      );
    }
  }

  function drawErrors({ errors }) {
    const chart = (name, what, pct, part, whole_, noun) =>
      drawBlock(
        name,
        what,
        errors,
        "No checks and no rounds are on record for the last 14 days.",
        (rows) => [
          columns({
            label: `${what} per day, in percent`,
            rows: byDay(rows, (r) => (r[pct] === null ? null : r)),
            series: [{ color: COLORS.bad, value: (r) => r[pct] }],
            format: (n) => `${upToTwo.format(n)}%`,
            floor: 10,
            describe: (r) => [
              { value: formatPct(r[pct]), label: "", color: COLORS.bad },
              { value: `${whole.format(r[part])} of ${whole.format(r[whole_])}`, label: noun },
            ],
          }),
        ],
      );
    chart(
      "failed",
      "Failed service checks",
      "failed_checks_pct",
      "failed_checks",
      "checks",
      "checks",
    );
    chart(
      "unsettled",
      "Unsettled rounds",
      "rounds_not_settled_pct",
      "rounds_not_settled",
      "finished_rounds",
      "rounds",
    );

    const table = $("errors-table");
    if (errors.error || errors.rows.length === 0) {
      fill(table);
      return;
    }
    fill(
      table,
      dataTable(
        [
          { label: "Day", value: (r) => formatDay(r.day) },
          {
            label: "Failed checks",
            value: (r) => (r.checks === 0 ? "no data" : `${r.failed_checks} of ${r.checks}`),
          },
          { label: "Failed watcher writes", value: (r) => r.watcher_db_write_errors ?? "no data" },
          {
            label: "Never settled",
            value: (r) =>
              r.finished_rounds === 0
                ? "no rounds"
                : `${r.rounds_not_settled} of ${r.finished_rounds}`,
          },
        ],
        errors.rows.toReversed(),
        "Errors per day",
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // The verdict
  // ---------------------------------------------------------------------------
  function setVerdict(state, title, detail) {
    // Unchanged text stays in place, so a screen reader does not repeat it on every refresh.
    if ($("verdict-title").textContent !== title) $("verdict-title").textContent = title;
    if ($("verdict-detail").textContent !== detail) $("verdict-detail").textContent = detail;
    $("verdict").dataset.state = state;
  }

  const SPOKEN = { site: "the site", faucet: "the faucet", watcher: "the room watcher" };
  function listOf(rows) {
    const text = new Intl.ListFormat("en").format(rows.map((r) => SPOKEN[r.service]));
    return text[0].toUpperCase() + text.slice(1);
  }

  function drawVerdict({ uptime, bots }) {
    if (uptime.error) {
      setVerdict("unknown", "Status could not be loaded", uptime.error);
      return;
    }
    const rows = uptime.rows;
    const down = rows.filter((r) => r.current_status === "down");
    const unknown = rows.filter((r) => r.current_status === "unknown");
    const last = rows
      .map((r) => r.last_checked_at)
      .filter(Boolean)
      .sort()
      .at(-1);
    const when = last
      ? `Last check ${formatAge(last)}, at ${formatTime(last)} UTC. A check runs every 5 minutes.`
      : "The first check comes within 5 minutes after monitoring.sql is applied.";
    if (!last) setVerdict("unknown", "No checks yet", when);
    else if (down.length > 0) {
      setVerdict("down", `${listOf(down)} ${down.length === 1 ? "is" : "are"} down`, when);
    } else if (unknown.length > 0) {
      const title =
        unknown.length === rows.length ? "No recent check" : `${listOf(unknown)}: no recent check`;
      setVerdict("unknown", title, `${when} The status right now is not known.`);
    } else if (bots.rows?.[0].current_status === "no_bots") {
      setVerdict("down", "Rounds run without bots", when);
    } else if (bots.error) {
      setVerdict("up", "Site, faucet and watcher are up", `${when} The bots could not be checked.`);
    } else {
      const quiet = bots.rows[0].current_status === "no_rounds";
      setVerdict(
        "up",
        "Everything is running",
        quiet ? `${when} Nobody started a round in the last 24 hours.` : when,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------
  const config = window.SNATCHERS_MONITORING;
  const shown = {};
  let loadedAt = 0;
  let loading = false;

  function draw() {
    drawVerdict(shown);
    drawServices(shown);
    drawRooms(shown);
    drawLatency(shown);
    drawErrors(shown);
  }

  function notice(text) {
    $("notice").hidden = text === null;
    if (text !== null && $("notice").textContent !== text) $("notice").textContent = text;
    $("board").toggleAttribute("data-stale", text !== null);
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    $("refresh").setAttribute("aria-disabled", "true");
    $("refresh").textContent = "Refreshing";
    const [from] = lastDays();
    const names = Object.keys(VIEWS);
    const results = await Promise.all(
      names.map((name) =>
        readView(config, VIEWS[name][0], VIEWS[name][1](from)).then(
          (rows) => ({ rows }),
          (error) => {
            if (!(error instanceof ViewError)) throw error;
            return { error: error.message };
          },
        ),
      ),
    ).finally(() => {
      loading = false;
      $("refresh").removeAttribute("aria-disabled");
      $("refresh").textContent = "Refresh";
    });

    const failed = results.filter((result) => result.error);
    if (failed.length === names.length && loadedAt > 0) {
      // Keep the last good numbers on screen and say how old they are.
      notice(
        `Refresh failed. ${failed[0].error} The numbers on this page are from ${formatTime(loadedAt)} UTC.`,
      );
      if (Date.now() - loadedAt > STALE_MS) {
        setVerdict(
          "unknown",
          "No recent data",
          `The last numbers were loaded ${formatAge(loadedAt)}.`,
        );
      }
      return;
    }
    names.forEach((name, i) => (shown[name] = results[i]));
    if (failed.length < names.length) loadedAt = Date.now();
    notice(null);
    hideTooltip();
    draw();
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideTooltip();
  });
  window.addEventListener("scroll", hideTooltip, { passive: true });

  const problem = configProblem(config);
  if (problem !== null) {
    setVerdict("unknown", "This page is not set up", problem);
    $("board").hidden = true;
    $("refresh").hidden = true;
    return;
  }
  $("refresh").addEventListener("click", refresh);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - loadedAt > REFRESH_MS) refresh();
  });
  setInterval(() => {
    if (!document.hidden) refresh();
  }, REFRESH_MS);
  refresh();
})();
