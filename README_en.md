<p align="center"><a href="README.md">简体中文</a> | <b>English</b></p>

<h1 align="center">Mive Terminal</h1>

<p align="center">
  <b>A research workbench for China A-shares, US stocks, and Hong Kong stocks</b><br>
  Watchlist and holdings · Daily review · Industry news · Industry research · Company deep dive · Backtesting · Document library · 183 data endpoints
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-yellow"></a>
  <a href="CHANGELOG.md"><img alt="Source v2.2.7" src="https://img.shields.io/badge/source-v2.2.7-F35D2B"></a>
  <img alt="Markets: CN, US, HK" src="https://img.shields.io/badge/markets-CN%20%7C%20US%20%7C%20HK-0b7285">
  <img alt="183 data endpoints" src="https://img.shields.io/badge/data-183%20endpoints-2f9e44">
  <img alt="AI: Claude Code, Codex, WorkBuddy, or a model API" src="https://img.shields.io/badge/AI-Claude%20Code%20%7C%20Codex%20%7C%20WorkBuddy%20%7C%20API-black">
</p>

<p align="center">
  <a href="https://mive.top/">Website</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#data-and-markets">Data</a> ·
  <a href="#supported-ai">Supported AI</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#security-and-privacy">Privacy</a> ·
  <a href="#development-and-tests">Development</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

Mive Terminal is a research workbench for China A-shares, US stocks, and Hong Kong stocks. Open it to see the indices, your watchlist, and your holdings P&L first, then review the market, follow the news, research industries and companies, and test ideas, all in one page, and your research records and documents stay on your own computer.

- **9 primary sections**: Home, Daily review, Close review, Industry news, Industry research, Research tools, My stocks, Library, and Connect AI. Home opens with China and global indices, then your watchlist and holdings (with holdings P&L and today's P&L, prices refreshing on their own while markets are open), and the chat below them. Sections with several pages fold them into a second level; Research tools, for example, holds Company deep dive, Bull/bear debate, Backtesting, and Candidate pool, and Industry research lists each sector directly.
- **183 data endpoints** (36 layers) across CN, US, and HK: quotes, candles, tick trades, financial statements, consensus, filings, reports, fund flows, Southbound flows and A/H premiums, top-10 shareholders, revenue breakdowns, US and HK company profiles, dividends, and earnings release dates, options, index constituents and valuation, futures and commodities, earnings previews / institutional visits / insider trades / buybacks / share pledges / dragon-tiger list / lock-up expiries, convertible bonds, SEC / FINRA / CBOE, news, macro data, industry thermometers, hiring, and more.
- **Six-stage company research (A-shares, Hong Kong, US)**: company profile → financials → earnings expectations → valuation → risk → report. Raw data keeps its source; derived figures keep their calculations.
- **Document library**: import PDFs, Word files, and more; search them, ask questions, and follow citations back to the source text.
- **Backtests and portfolio checkups**: describe an idea in chat and backtest it against an index, with cumulative-return, drawdown, monthly, and yearly charts; record holdings as individual transactions and check them by currency for returns, concentration, risk contribution, industry exposure, and correlation, or replay past market drawdowns at today's weights.
- **Bring your own AI**: a Claude Code, Codex, or WorkBuddy subscription, or any Chat Completions–compatible model API such as DeepSeek, Qwen, Kimi, or MiMo.
- **Runs on Windows, macOS, and Linux**; it can also run on a macOS / Linux cloud computer and be opened remotely through a link with an access token.

The product UI is in Chinese.

---

## Screenshots

![Dark home page: AI chat, global indices, and live-site entries](assets/screenshots/2026-12-11/home-dark.png)

<details>
<summary>Light theme</summary>

![Light home page: AI chat, global indices, and live-site entries](assets/screenshots/2026-12-11/home-light.png)

</details>

The home page opens with the AI chat, then global indices, then entries into each feature grouped under "live sites" and "research tools". The sidebar stays expanded by default and can be collapsed.

<table>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/daily-review.png" alt="Daily review"><br><b>Daily review</b>: breadth, turnover, limit-up streaks, margin balance, and where the main indices sit over the longer term</td>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/close-review.png" alt="Close review"><br><b>Close review</b>: an archive built at 15:35 and 18:45 each day, with triggered signals, data quality, and the history table</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/stock-overview.png" alt="Stock deep dive · overview"><br><b>Stock deep dive · overview</b>: K-line with adjustable period and price adjustment, earnings preview and look-back, event look-back</td>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/sectors.png" alt="Industry research"><br><b>Industry research</b>: 20 sectors, each with a set of step-by-step research prompts</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/intel.png" alt="Intelligence radar"><br><b>Intelligence radar</b>: 90 public sources, last 3 days of news, grouped by industry</td>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/candidates.png" alt="Candidate screen"><br><b>Candidate screen</b>: checks index constituents one by one against your conditions; it filters out, it does not rank</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/debate.png" alt="Long-short debate"><br><b>Long-short debate</b>: the same objective data is argued from both sides, producing points of disagreement and a verification list</td>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/backtest.png" alt="Backtest"><br><b>Backtest</b>: describe the idea in chat; the Agent fills in the conditions, picks the tools, and runs the backtest</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/global-news.png" alt="Global news"><br><b>Global news</b>: the morning brief's main thread and a five-minute scan, grouped by section</td>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/us-radar.png" alt="US market radar"><br><b>US market radar</b>: systemic-risk flag, breadth premium, term spread, VIX, and credit indicators</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/astock-intraday.png" alt="A-share intraday"><br><b>A-share intraday</b>: a snapshot every 15 minutes during the session, with the day's and history's timeline</td>
<td width="50%" valign="top"><img src="assets/screenshots/2026-12-11/xuanxue.png" alt="Divination screen"><br><b>Divination screen</b>: plum-blossom numerology, five-element use, three-sided reading — cultural research, not investment advice</td>
</tr>
</table>

Captured on December 11, 2026 (market open) from the public deployment as a visitor: not signed in, no AI connected. Quotes, news, and rankings are public data the pages fetched at capture time; the stock deep dive uses Kweichow Moutai (600519) as the demo symbol and the candidate screen shows one completed check. Visitors cannot see any watchlist, holdings, or research records, and the screenshots contain no account or private data. The screenshots only show the interface and are not investment advice. See [capture notes](assets/screenshots/2026-12-11/README.md).

## Features

The sidebar has 9 primary sections; those with several pages fold them into a second level (click the arrow next to a section to expand it; with the sidebar collapsed to icons, clicking an icon opens its pages beside it):

<table>
<thead>
<tr><th nowrap>Section</th><th nowrap>Page</th><th>What it does</th></tr>
</thead>
<tbody>
<tr><td nowrap>Home</td><td nowrap>—</td><td>China and global indices, your watchlist, and your holdings (market value, holdings P&amp;L, today's P&amp;L, prices refreshing on their own while markets are open) first; chat with AI below, and open features from the grouped directory</td></tr>
<tr><td nowrap>Daily review</td><td nowrap>—</td><td>Where the market stands at a glance: breadth, turnover, short-term sentiment (limit-ups / limit-downs / failed seals, how yesterday's limit-ups did today, promotion rates, limit-up streaks), where the indices sit over the longer term, margin balance, equity vs. bond yields, sector fund flows, and the Dragon-Tiger list; limit-up stocks grouped by industry and compared with the previous two trading days</td></tr>
<tr><td nowrap>Close review</td><td nowrap>—</td><td>A close-of-day briefing generated automatically after each trading session, with the day's report and history; before the open it shows the previous session and says why</td></tr>
<tr><td nowrap>Industry news</td><td nowrap>Intelligence radar</td><td>News, company filings, and event leads that warrant further checking</td></tr>
<tr><td nowrap>Industry news</td><td nowrap>Industry signals</td><td>Supply-chain signals such as GPU rental rates, monthly industry data, raw materials, and hiring</td></tr>
<tr><td nowrap>Industry research</td><td nowrap>20 sectors</td><td>The sidebar lists the 20 industry sectors directly (click Industry research itself for an overview of all of them). Each sector has its own page with a set of step-by-step research prompts: have the AI read the research reports first, then work through technology roadmaps, the supply chain, and the competitive landscape one page at a time; copy a prompt into your own AI or drop it into the chat in the upper-right corner. Your AI produces the sector content from what it finds; the product doesn't pre-fill it</td></tr>
<tr><td nowrap>Research tools</td><td nowrap>Company deep dive</td><td>Pick one stock (A-share, Hong Kong, or US) and switch between two tabs: <strong>Overview</strong> shows the candlestick chart, an earnings preview and review, and event reviews (earnings pre-announcements, major-shareholder trades, buybacks, institutional visits, dragon-tiger list appearances, and lock-up expiries for A-shares; earnings releases for Hong Kong and US stocks); <strong>Deep research</strong> works through business, financials, earnings expectations, valuation, and risks to produce an evidence-backed report that can be turned into a share card</td></tr>
<tr><td nowrap>Research tools</td><td nowrap>Bull/bear debate</td><td>A-shares only for now: compares supporting and opposing views to find missing assumptions, risks, and counterevidence</td></tr>
<tr><td nowrap>Research tools</td><td nowrap>Backtesting</td><td>Describe an idea in chat and check a defined rule against historical data, compared with an index and charted</td></tr>
<tr><td nowrap>Research tools</td><td nowrap>Candidate pool</td><td>Check your watchlist, holdings, or an index's constituents against conditions you set; each condition shows met, not met, or missing data; listed by code, not ranked</td></tr>
<tr><td nowrap>My stocks</td><td nowrap>Watchlist and holdings</td><td>Two tabs. <strong>Watchlist</strong>: add companies in bulk by name, pinyin, or symbol, refresh quotes, and keep tracking them; A-shares show how far they are from the exchanges' abnormal-volatility thresholds, and stocks you hold are marked. <strong>Holdings</strong>: keep a transaction ledger, see positions, P&amp;L, and returns alongside quotes, run a portfolio checkup, and replay past drawdowns; this is not an order-entry tool. Click a stock name to open it in Company deep dive</td></tr>
<tr><td nowrap>My stocks</td><td nowrap>Event calendar</td><td>Upcoming earnings, lock-up expiries, and ex-dividend dates for your watchlist and holdings, on one timeline with your ledger's verdict and review dates; every entry names its source</td></tr>
<tr><td nowrap>My stocks</td><td nowrap>Reminders</td><td>After each A-share trading day closes, a close summary, watchlist changes, and criteria that have come due land in an inbox; optionally pushed to system notifications or Feishu / WeCom / DingTalk group bots</td></tr>
<tr><td nowrap>Library</td><td nowrap>My reports</td><td>Import, read, and search your own documents; ask questions and check the source text</td></tr>
<tr><td nowrap>Library</td><td nowrap>Research records</td><td>Revisit, search, and manage research, backtest, and debate reports by date</td></tr>
<tr><td nowrap>Connect AI</td><td nowrap>—</td><td>Choose a subscription or model API; once tested, it is shared across the product; pinned to the bottom of the sidebar</td></tr>
</tbody>
</table>

Old addresses (/watchlist, /portfolio, /stock-data) still open and redirect to the new locations; the old debate tab on the stock page (?tab=debate) redirects to the Bull/bear debate page with the same stock selected.

### Home

The home page shows your own stocks first and the chat below them:

- **China and global indices**: SSE Composite, CSI 300, SZSE Component, and ChiNext for A-shares; Dow Jones and Nasdaq Composite for the US; Hang Seng and Hang Seng Tech for Hong Kong.
- **My watchlist**: price and percentage change; the first 10 are listed and the rest expand on click. Click a name to open it in Company deep dive.
- **My holdings**: shares and cost come from your transaction ledger; each row shows price, market value, holdings P&L (amount and percentage), and today's P&L. Totals are kept separate for CNY, HKD, and USD and never converted and added together. Today's P&L = (price − previous close) × shares; when a stock had a buy, sell, or share split/bonus on its latest trading day, the previous close alone can't give the answer, so it is left out with the reason shown under the "—". The latest trading day comes from the quote's own trade date first, so holidays are handled too (the quote stays on the last day before the holiday). A missing price or previous close shows "—" with a note, never 0; ledger entries with bad data that were left out of the calculation get the same warning as on the holdings page.
- **Prices refresh on their own**: watchlist and holdings about every 3 seconds during trading hours while the page is in front; indices every 15 seconds while any of the A-share, Hong Kong, or US markets is open. Hong Kong counts until 16:10, so the closing-auction price is picked up too. Nothing refreshes when markets are closed or the window is in the background; the index strip has a manual refresh button. Quotes are Tencent snapshots, not tick-by-tick data.
- With privacy mode on, amounts are masked and percentages still show. This part of the home page is read-only: it never starts research, calls a model, or changes your ledger.

Below that, ask questions directly. Other sections also have a chat button in the upper-right corner for discussing the current page.

Once a subscription or model API is connected, the AI searches the web, reads pages, fetches data, and runs calculations as each question needs; questions that need no new data, such as explaining a concept, framing ideas, or translating, are usually answered directly. A full research run starts only after you confirm it; a conversation never turns into one automatically. You can browse every section before connecting AI.

Every answer ends with "Sources this turn": which data was fetched (source, time fetched, number of items, and a note when only part of it came back or a cached snapshot was used), which web pages were read (with links), and which page of which of your uploaded reports was cited, with failed calls listed separately. If nothing was looked up, the answer says so: nothing in it can be traced to a source.

Every number in a chat answer is checked for a source: it has to appear in your message, the current page, the data and web pages fetched, or earlier in the conversation, or be the result of a calculation written out in the answer. A number with no source is replaced by 「（略※）」 ("omitted"), the answer ends with a note saying how many were replaced, and the rest is shown as usual. Numbers that aren't data, such as dates, years, IDs, index names like CSI 300, and moving-average windows, aren't checked, and neither are example figures the answer labels as hypothetical (「假设」). The check confirms that a number appears in those sources, not that it is used correctly. Common-knowledge figures such as board-lot sizes or daily price limits are also replaced when nothing in the conversation backs them up.

### Daily review

Daily review shows where the market stands as soon as you open it, and the Agent can write a review from what's on the page. During trading hours it shows today (numbers keep changing until the close); you can switch to the previous trading day for a complete day. From top to bottom:

- **Market state**: eight tiles at a glance — advancers and decliners, Shanghai + Shenzhen turnover against its 20- and 60-day averages, limit-ups / limit-downs / seal rate, the longest limit-up streak, how yesterday's limit-ups did today on average, how many indices are above their 20 / 60 / 250-day moving averages, the 5-day change in margin balance, and the CSI 300 P/E and dividend yield next to the 10-year government bond yield.
- **Short-term sentiment**: the advance/decline distribution (23 buckets from limit-up to limit-down) and per-exchange counts and turnover for Shanghai, Shenzhen, and Beijing; what yesterday's limit-ups did today (average and median change, share up, share that hit the limit again) and the losing side (limit-downs, failed seals, yesterday's limit-ups down 5% or more today); promotion (how many first-day limit-ups made a second day, second made a third, and so on); streak stocks (streak length, time first sealed, that day's price and turnover, free-float market cap, industry, and Tonghuashun theme); and the hot-surge list (Tonghuashun official: stocks gaining the most heat, current value only — no date, no history, never read as that business day's ranking).
- **Longer term**: 5 / 20 / 60 / 250-day and year-to-date changes for eight major indices, how far each is from its one-year high, and whether it sits above or below its 20 / 60 / 250-day moving average; a 60-day turnover chart with average lines (today's unfinished bar isn't compared with full-day averages); the margin balance trend; and the gaps between the CSI 300 dividend yield, earnings yield, and the 10-year government bond yield.
- **Where the money went**: sector net inflows and outflows (falls back to Sina when Eastmoney is unavailable, with the method labeled), the top 20 stocks by turnover, and the top net buys and sells on the Dragon-Tiger list.

Each block shows its own data date; the distribution, sector flow, turnover-ranking, and hot-surge sources only serve today / their current values, so when you look at the previous trading day they are marked as a snapshot of right now. A block that couldn't be fetched says so and why instead of showing 0. Labels such as 偏强 (firmer) or 活跃 (active) come from fixed thresholds written on the label. Everything is a summary of public data; nothing here predicts the market.

Limit-up stocks are grouped by their Eastmoney industry, compared with the previous two trading days, and sorted into four tiers by count: **sustained** (连续集中: 3 or more limit-ups in the same industry today, and at least 2 on each of the previous two trading days), **today only** (今天集中: 3 or more today, but not at least 2 on both previous days), **scattered** (零散: 2), and **single** (单只: 1). Each industry lists its limit-up stocks, their streak lengths, the top streak (longest streak; on a tie, the one sealed earliest) and the streak ladder (how many stocks at each streak length), and the most frequent Tonghuashun theme tags. Tiers are fixed counting rules: they don't say whether a move will last, and they aren't recommendations. Industry names are Eastmoney's abbreviations (at most 4 characters), and theme tags are Tonghuashun's market narrative, not verified causes. If a previous day's limit-up pool couldn't be fetched, the page says it can't tell whether the concentration is sustained, instead of counting it as 0. When the Agent writes a review, the sector part follows these four tiers in order, with headings of 25 characters or fewer and no hype words.

### Industry research

Industry research lists 20 industry sectors (humanoid robots, AI compute, HBM, optical interconnect, PCB, semiconductor localization, solid-state batteries, nuclear fusion, and more). Each sector comes with a set of step-by-step research prompts: step 1 has the AI read the reports in your library about that sector first, then find public industry reports from this year and last year; each later step produces one page, such as overview, technology roadmap, supply chain and value, global landscape, and certainty map (optical interconnect, HBM, humanoid robots, and PCB use their own pages). Years follow the date you open the page; none are hard-coded.

Copy any step into the AI you usually use, or click **Send to Agent** to drop it into the input box of the chat in the upper-right corner, where you read it before sending; nothing is sent automatically. Click **Save to records** under an answer to build up research notes for that sector.

The sector content isn't pre-filled: the prompts give only the research method, and your AI produces the content from what it finds at the time. Every number must carry a source and year, and anything it can't find is marked 「未查到」 ("not found"). The prompts stay on the industry: companies are described only by their place in the supply chain, with nothing on valuation, buying, or selling.

### Candidate pool

The Candidate pool checks stocks one by one against conditions you set, within a scope you pick: your watchlist, your holdings, or the constituents of the CSI 300, CSI A500, CSI 500, CSI 1000, CSI 2000, SSE 50, STAR 50, or ChiNext index (constituents come from the constituent files on the CSI and CNI index websites). Conditions can be ranges for P/E (TTM), P/B, total market cap, the day's turnover value, and turnover rate, plus excluding ST / \*ST / delisting-period stocks and stocks with no trades that day (suspended). Quotes come from Tencent.

Every stock and every condition shows met, not met, or missing data, with the actual value. Results are split into three groups (all met, missing data, not met), listed by stock code, with no ranking or scoring; "all met" only means a stock passed the conditions you set. A value the source didn't provide counts as missing, not as 0; a loss-making company's P/E is negative and shown as such. Before the open almost nothing has traded yet, so the suspended condition is marked as missing then. Funds, bonds, HK stocks, and US stocks in your watchlist or holdings are not checked, and the page says so. "Research" opens that stock in Company deep dive.

### Company deep dive

Company deep dive starts with picking one A-share, Hong Kong, or US stock, then has two tabs: Overview and Deep research. Picking a stock only opens it; research never starts by itself. For A-shares, a **Bull/bear debate** button in the header opens the debate page with that stock.

Deep research works through six stages: **company profile → financials → earnings expectations → valuation → risk → report**. Alongside the report, each stage keeps its source material, calculations, conflicts between sources, and data gaps: missing data is recorded as a gap, not treated as zero, and results that cannot be verified are not presented as complete.

Hong Kong and US companies go through the same six stages with market-specific rules. The run first checks the company's identity (the names reported by the quote source and the company-profile source must match; if they do not, the report says so). Financials only use figures already published on the research date (filtered by announcement date); quarterly, full-year, and year-to-date figures are labeled separately, and trailing-four-quarter totals are derived from year-to-date figures rather than forced into calendar quarters. When the share price or market cap and the profits are in different currencies (for example, Tencent is quoted in HKD and reports in RMB), the P/E is calculated after converting with the exchange-rate data, copied as is. Consensus uses the current and next fiscal years. The reference quote day follows the market's benchmark (S&P 500 for the US, Hang Seng Index for Hong Kong), and the P/E history percentile uses Baidu Gushitong's P/E TTM series. Hong Kong and US companies do not disclose deducted net profit, so that P/E cell is marked as not obtained; quarter-on-quarter change is not calculated in this version.

Each item under "Inferences" in the report carries one of four confidence tiers: disclosed and confirmed / supported inference / unverified lead / contradicted. Every tier except "unverified lead" must cite an evidence or calculation ID. The report opens with caliber notes when a calculation mixes currencies, TTM and single-quarter calculations end in different periods, the financials are not the latest period due under A-share periodic-report deadlines, or annualizing deducted net profit × 4 is inflated or depressed by seasonality. A number in the report that cites no ID and cannot be traced to this run's data or calculations (or, on a line citing one of your library documents, to the excerpt used) is replaced with "〔未核实〕" (unverified) before delivery; the report opens by saying how many, and the run is marked incomplete. Dates, IDs, and lines or tables stated as assumptions or scenarios are exempt.

The Overview tab shows a candlestick chart with 5/10/20/60-day moving averages and volume, on daily, weekly, or monthly bars; A-shares can switch between forward-adjusted, backward-adjusted, and unadjusted prices. It shows market data only, with no buy or sell markers; Beijing Stock Exchange stocks are not supported yet.

Below the chart is an earnings preview and review card for A-shares, Hong Kong, and US stocks. It shows the next report date (for A-shares, the Eastmoney scheduled disclosure date, which companies can change, so exchange announcements are authoritative; for HK and US stocks, the Yahoo date, labeled as estimated or company-announced), the consensus mean and range (full-year EPS for A-shares, current-quarter EPS for HK and US stocks), and, for A-shares, the company's preliminary earnings estimate for the next period when there is one. For past reports it shows the move on the first trading day after each release (adjusted closing prices, including that day's market move; reports that land on the same day count once), compared with the average absolute move of the previous few, and how far actual results were from expectations (the preliminary estimate range for A-shares, consensus for HK and US stocks). Every number comes from the calculation library. It only describes the past: no forecast for the next report and no target price. Moves for Beijing Stock Exchange stocks aren't supported yet (the quote source doesn't cover them), and anything that couldn't be fetched is listed as a gap. When you ask the Agent from this page (「问 Agent」), the card goes along with your question.

The Overview tab also has an event review. For A-shares, pick one of seven kinds of events—preliminary earnings estimates, major shareholders increasing or reducing their stakes, buyback plans, institutional visits, dragon-tiger list appearances, or lock-up expiries (Eastmoney data)—and it lists every past occurrence for that stock with the cumulative excess return against the CSI 300 from 5 trading days before to 20 trading days after (each day's move minus the index's move that day, added up). It gives the mean, median, and share of positive outcomes for four windows (the 5 days before, days 0–1, days 0–5, and days 0–20) and draws the average path; preliminary estimates are also split into improving (预增, 略增, 扭亏, 减亏) and worsening (预减, 略减, 首亏, 增亏), dragon-tiger appearances into net buying and net selling by the listed trading seats, and lock-up expiries into large (shares actually becoming tradable are at least 1% of total shares) and small. Buybacks count from the day the plan was first announced; institutional visits count from the day the visit record was published (Eastmoney keeps only about the last year); the dragon-tiger list comes out after the close, so day 0 is the next trading day and the listing day's own move falls in the 5 days before; lock-up expiries also show batches already scheduled but not yet reached at the top (listed only, no returns). Hong Kong and US stocks use earnings releases: Hong Kong uses annual, interim, and quarterly results announcements from HKEXnews, and anything published after the 16:00 close starts from the next trading day (on half-day sessions such as Christmas Eve and Lunar New Year's Eve, afternoon releases still count as that day), measured against the Tracker Fund (tracks the Hang Seng Index); US stocks use 8-K filings for results of operations (Item 2.02): with an SEC contact filled in on the Connect AI page (an English name and email, which the SEC requires of every visitor), dates come from the SEC's official full-text search and are complete even for big banks; without it they come from Eastmoney's copy of the filings, which can miss big banks that file over a thousand debt filings a year, and the result suggests filling in the contact. Day 0 is the US Eastern filing date (most companies report after the close, so watch days 0–1), measured against SPY. Foreign issuers (ADRs) report on 6-K and aren't covered; Hong Kong and US daily prices go back only about 10 years, so earlier events are skipped. Announcements on the same day count once; events with a trading halt inside the window are listed but left out of the averages; recent events that haven't reached 20 trading days count only in the windows they've completed; events close enough for their windows to overlap are flagged; with fewer than 8 events no averages are given, only the individual results. A-share prices are forward-adjusted and the CSI 300 is a price index without dividends; Hong Kong and US prices are Yahoo split-adjusted closes, and the comparison ETFs are closes without dividends too. Major-shareholder trades for Hong Kong and US stocks aren't included in this version. Most companies have bought back shares only a few times and institutional visits cover only about a year, so these often have fewer than 8 events and show only the individual results. Data is fetched only when you click Start, and the result goes along when you ask the Agent; it only describes the past, with no forecasts and no buy or sell signals.

Once a company has been researched more than once, you can pick another run to compare when you open a report: key data is lined up item by item as changed / added / gone, each value traceable to its own evidence ID, and the report shows which lines changed in each section. It only puts what the two runs said side by side and does not interpret price moves; evidence and calculation IDs are regenerated on every run, so they are ignored in the comparison.

Research the same stock again with a different Agent, and the research process comparison puts those runs side by side: how much evidence was fetched and how much was actually cited, how many of the report's numbers that cite an evidence or calculation ID actually match it, how many stages had complete data, how many passed validation on the first try, how many gaps were written down, and how long each run took. It compares only the research process—not whether the conclusions were right, and not returns; there is no total score and no ranking, and anything that couldn't be read shows as "—". When the runs used different data scopes or covered only some stages, the page says so first, since the counts then can't be compared directly. Once the comparison is shown, it lists the subscription Agents signed in on this machine (Codex / Claude Code / WorkBuddy); one click has that Agent research the same stock with the same data scope, using its subscription for that run only, without changing your saved AI settings. The comparison can be saved to your research notes, and "This week's comparison" next to the research archive collects every stock researched by at least two different Agents in the last 7 days into one note that stays on this machine.

Once a report passes its checks, you can make a share card: a portrait (phone) or landscape PNG, or copy it as text. The card only carries raw data from this run (price, market cap, P/E, P/B, revenue, net profit attributable to shareholders, and consensus EPS, each with its date and source; when sources give different values for the same period, all of them are listed, up to two per item on the image and three in the text version), how many evidence items, sources, and calculations were used, which data had gaps, and a disclaimer. It leaves out the report's judgments, scores, and target prices.

View progress and request a stop while it runs; the status survives a page refresh. A stop request is not a confirmed stop, and the page shows the two states separately. Reports, evidence, and calculation records are saved in Research records.

### My reports

Import PDF, DOCX, TXT, MD, or CSV files to read, search, and ask questions about them. Citations in answers lead back to the source text; text PDFs keep page references, while scanned PDFs need OCR first. **A citation does not prove an inference is correct: check the source and calculation assumptions.**

Original files are stored and parsed locally; only passages matched by search are sent to the selected model. Local storage does not mean everything runs offline.

### Bull/bear debate and backtesting

**Bull/bear debate** (its own page under Research tools, A-shares only for now; the button in the Company deep dive header brings the current stock along) brings different analytical perspectives to the same material, with supporting arguments, risks, and rebuttals, to surface unresolved disagreements.

**Backtesting** checks explicit historical rules. Describe the rule in plain language; missing conditions are asked for, and the backtest runs once they are complete. Failures and unsupported conditions are stated plainly; an unexecuted task is never presented as a result.

- Index comparison: the CSI 300 Index for A-shares, the S&P 500 ETF (SPY) for US stocks, and the Tracker Fund of Hong Kong (02800.HK, tracking the Hang Seng Index) for Hong Kong stocks. If the index cannot be fetched, the backtest falls back to an equal-weight buy-and-hold of the tested symbols and says so.
- 43 numeric metrics, plus monthly / yearly return tables and the five deepest drawdowns. Each run is repeated on the same signals with fees and slippage set to zero, so the report shows a before/after-cost comparison and how many percentage points costs took. Four charts appear below the report—cumulative return vs. benchmark, underwater drawdown, monthly return heatmap, and yearly return bars—drawn from the same numbers as the report. Charts show only in the current session; Research records keeps the report and the yearly-return and drawdown tables.
- Robustness checks (a Sharpe confidence interval and segment tests) and a sensitivity grid over neighboring parameters; the page states that this does not identify optimal parameters or predict future performance.
- Four built-in rules: buy-and-hold, moving-average crossover, RSI mean reversion, and RSRS timing. RSRS is written from the formulas in Everbright Securities' public 2017 research report: each day, regress the last 18 days' highs on their lows and check whether the slope's z-score crosses ±0.7. The report tuned these parameters on the CSI 300 Index, so they may not hold for individual stocks. The first 617 daily bars only warm up the indicator and are never held, so RSRS needs a longer range (with the default parameters, about 3.5 years for swing and 4.5 years for long-term; a shorter range is refused with the shortfall stated). With fewer than 10 closed trades, the report says the result cannot show whether the method works. It is for historical backtests only and gives no reading for today.
- Multiple symbols in one run form an equal-weight portfolio. A-share backtests cover individual stocks only; ETFs, indices, and convertible bonds are rejected.
- On the last day of a backtest, positions that can be sold are closed at the close. Shares bought that day (A-share T+1; after a last-day top-up only the added shares stay, the rest is closed), a position closing locked at limit-down, or one with no quote that day is not given a made-up sale: it stays in ending equity at the close, and the report names it.

Both require a connected AI. Reports are saved in Research records. Historical performance does not predict future results and is not a trading recommendation.

### Watchlist and holdings, research records

Watchlist and holdings has two tabs: Watchlist holds the companies you follow and marks the ones you already hold; Holdings keeps a transaction ledger, with performance, transactions, checkup, and drawdown replay as tabs lower on the page. Click a stock name to open it in Company deep dive. Research records keeps research, backtest, and debate reports by date. A-share, US, and Hong Kong symbols all work.

- Finding stocks: Company deep dive, Bull/bear debate, and Holdings (when recording a transaction) share one search box; "gzmt", "茅台", and "600519" all find Kweichow Moutai. Watchlist accepts a pasted list of symbols, Chinese names, or pinyin initials, and lists candidates when a term is ambiguous. If the search service is unreachable, it falls back to symbols only and says so.
- Abnormal-volatility proximity: A-share watchlist stocks show how far they are from the exchanges' "abnormal volatility" and "severe abnormal volatility" thresholds: the cumulative deviation over 3, 10, and 30 trading days (the stock's change minus its benchmark index's change over the same period) against each threshold, plus how many same-direction abnormal-volatility events have already occurred within 10 trading days. Thresholds follow the 2026 revised trading rules of the Shanghai, Shenzhen, and Beijing exchanges; results are estimated from the public rules, and exchange announcements are authoritative. It only shows the distance to each threshold, with no view on direction and no forecast. Beijing Stock Exchange stocks (not supported by the quote source), funds, bonds, and US / HK stocks are skipped, and the page says so; the main-board turnover criterion isn't computed because daily bars carry no turnover rate, and the page says that too.
- Transaction ledger: holdings are recorded as individual transactions—opening position, buy, sell, cash dividend, and bonus shares / split—and replayed by date into current positions, realized P&L, and dividends; cost basis can be first-in-first-out or moving average. Invalid transactions are listed with the reason and left out of the calculation. Totals are kept per currency, plus a reference line converted to CNY at the current exchange rate (rate and date shown). Old one-row-per-stock holdings are converted to "opening position" transactions automatically, after a backup to `ledger/持仓迁移备份-<date>/` in the data folder; a symbol that already has transactions you entered is left for you to decide.
- Returns: time-weighted return (how the chosen stocks themselves did) and money-weighted return (XIRR, what your money actually earned), separately per currency, with no annualized figure under one year. A-shares use unadjusted prices with share counts converted by the bonus shares you recorded; HK and US prices are restored to what they were at the time using the splits you recorded, so record bonus shares and splits. A stock with no prices is left out and listed as a gap rather than valued at cost; prices go back about 5 years, and positions sold out before that are not counted, with the number stated. Trades recorded without a fee count as zero fee; the notes say how many, and that the return may be overstated.
- Bulk import from a table: pick a CSV file or paste straight from a spreadsheet; it is parsed on your computer by column name and not sent to AI, and common broker export column names and GBK encoding are recognized. Each row goes through the same checks as entering a transaction by hand; bare numeric codes whose leading zeros a spreadsheet dropped (such as 1 or 700) are rejected so an A-share is never booked as a Hong Kong stock. You preview first (duplicates of existing transactions, rows that would oversell, and existing transactions the batch would make unusable are flagged), and the selected rows are written all together or not at all, after a backup to `ledger/持仓导入备份-<date>/`.
- Portfolio checkup: computed separately per currency—concentration, annualized volatility, maximum drawdown, one-day 95% VaR / ES, each holding's risk contribution, and pairwise correlations, plus industry exposure (Shenwan level 1 for A-shares; GICS sectors for Hong Kong and US stocks, from Eastmoney company profiles, with US stocks mapped up from Eastmoney's finer industry names), listing the holdings in each industry; ETFs and funds without industry data form their own group and don't count toward the single-industry alert. You set your own alert thresholds; crossings show at the top of the portfolio page. It reports numbers only, with no composite score; missing data is recorded as a gap.
- Scenario replay: replays several past market drawdowns at your current weights—five for A-shares (the 2015 crash, the January 2016 circuit-breaker drop, 2018, March 2020, and 2021–2024) and four each for Hong Kong and US stocks—showing portfolio return, maximum drawdown within the period, worst day, and the index over the same dates side by side; open a period to see the chart and each holding's contribution. Each currency is replayed on its own with no FX conversion. Holdings that were not yet listed or have no prices are listed as gaps, and when holdings with prices make up less than half of a group's value, no portfolio figure is given. A-shares go back to 2015 and Hong Kong / US stocks about 10 years; A-share ETFs, indexes and convertible bonds cannot be replayed in this version (Hong Kong and US ETFs can). Data is fetched only when you click Start; it looks back only—no forecasts and no trading suggestions.
- Tamper check: every finished research run and every record saved or deleted in the app gets a fingerprint in a local registry. Click Check at the bottom of Research records to find out whether reports, evidence, raw data, or ledger records were changed or deleted outside the app, and which files changed. The registry sits in the same folder as the data, so anyone who can edit the data can also rewrite the whole registry; the page therefore gives you a chain head to copy and keep somewhere else, and pasting it back later reveals such a rewrite.

Watchlist and portfolio drafts can also be transcribed by AI from screenshots or tables. **Review them and confirm before saving**; an upload never changes the ledger by itself. Selected content is sent to the current AI provider, so remove unrelated sensitive information first. Local temporary files are cleaned up after success, failure, or cancellation; keep the originals for checking. Local cleanup does not mean the model provider deletes content it has already received.

### Scheduled reminders

While the app is running, three messages are put together after each A-share trading day closes and land in the inbox on the Reminders page:

- **Close summary** (15:40 by default): major index moves, limit-up / failed-limit-up / limit-down counts, the longest limit-up streak, the top three industries by main-fund net inflow and outflow, and how many stocks made the Dragon-Tiger list.
- **Watchlist changes** (16:15 by default): each watchlist stock's change for the day (US and HK stocks show their quote date), titles of new filings for A-share watchlist stocks since the last run (up to 30 stocks), and A-share watchlist stocks at least 70% of the way to an abnormal-volatility threshold (estimated from the rules; exchange announcements are authoritative).
- **Criteria due** (16:30 by default): verdict criteria and falsifiers in your ledger that have reached their date, with titles of company filings since you wrote them (A-shares), as a reminder to come back and mark them. Criteria due on a weekend are reminded on the next trading day, and each one only once.

Facts only, no buy or sell suggestions; a block that could not be fetched says so instead of showing 0. Times are Beijing time and can be changed or turned off. Weekends and holidays are skipped; if the trading calendar cannot be fetched, nothing runs that day and the inbox says why. Nothing runs while the computer is off or the app is closed; when you open it later the same day, any task past its time runs once.

Pushes are optional: system notifications (macOS, Linux) and Feishu, WeCom, or DingTalk group bots. Messages go to the inbox either way. Bot URLs and secrets stay on your computer, and the page only shows them masked. You can set quiet hours (inbox only, no pushes); the same message is pushed at most once in 24 hours.

### Event calendar

The Event calendar lays out what is coming up for your watchlist and holdings over the next 7 / 30 / 90 days on one timeline, and every entry names its source:

- A-shares: scheduled periodic-report dates, lock-up expiries (actual shares unlocked), and ex-dividend dates (cash per 10 shares, bonus and conversion shares). Reports past their scheduled date and still unpublished are listed separately.
- US stocks: earnings dates (Nasdaq); dates that are only estimates are marked as estimated.
- HK stocks: there is no per-stock event source available yet, and the page says so. The same goes for A-share ETFs, other funds, and bonds, which these sources do not cover.
- Verdict deadlines, thesis review dates, and to-do due dates from your ledger sit on the same timeline; anything past its date and not yet handled is shown at the top.
- A macro calendar (Wallstreetcn, high-importance releases only) is hidden by default and can be turned on.

Up to 30 A-share stocks are checked, holdings first. A source that could not be fetched is listed separately, not treated as having no events.

Verdict criteria and falsifiers that are due and not yet judged sit at the top of the page, each with titles of company filings since you wrote it (A-shares; the source returns only the latest 30 filings each time, and the page says so when that does not cover the whole period). You mark them yourself after checking: met / not met for a verdict criterion, not triggered by the deadline / triggered for a falsifier, or stop tracking, with an optional one-line reason; a wrong mark can be reverted to pending. Judged criteria add up to a review table that only counts how many criteria were met. It does not count price moves or win rates.

## Data and markets

The data registry has **183 endpoints across 36 layers**. The 7 SEC endpoints need an SEC contact filled in on the Connect AI page (or the `VRA_SEC_CONTACT` environment variable); without it they say what's missing. Coverage includes quotes, candles, tick trades, financial statements, consensus, filings, reports, fund flows, positioning, Southbound flows, A/H premiums, company profiles, options, indices, futures and commodities, corporate events, convertible bonds, SEC / FINRA / CBOE, news, macro data, industry thermometers, hiring, restrictions, and data calendars. A-share data is synced to [a-stock-data](datasources/UPSTREAM.md) v3.10.2; US and Hong Kong data to [global-stock-data](datasources/UPSTREAM.md) v2.0.3 (plus the v2.2.0 Yahoo kline fix).

| | A-shares | US | Hong Kong |
|---|---|---|---|
| Data endpoints (coverage differs by market; see the catalog) | ✓ | ✓ | ✓ |
| Watchlist, portfolio, document library, AI chat | ✓ | ✓ | ✓ |
| Six-stage company research | ✓ | ✓ | ✓ |

- See "Company deep dive" above for how Hong Kong and US research differs.
- A registered endpoint is not a guarantee of third-party uptime; third-party public data may be delayed, incomplete, or wrong.

See [datasources/CATALOG.md](datasources/CATALOG.md) for the endpoint catalog.

## Supported AI

| AI | What you need |
|---|---|
| Claude Code subscription | Claude Code installed locally and signed in with a claude.ai subscription |
| Codex subscription | OpenAI's official Codex CLI (0.160.0 or later) installed locally and signed in with a ChatGPT account via `codex login` |
| WorkBuddy / CodeBuddy | Tencent's official CLI `@tencent-ai/codebuddy-code`, signed in by running `codebuddy` in a terminal; an older WorkBuddy desktop app (which bundles CodeBuddy Code) whose login can still be shared is also detected directly |
| Model API | Any Chat Completions–compatible service (DeepSeek, Qwen, Zhipu GLM, Kimi, MiMo, OpenAI, and others): enter the API base URL, model name, and key |

- On first launch the home page shows a setup dialog: a signed-in subscription can be tested and saved in one click, and **Other connection methods** opens Settings for API configuration. You can dismiss the dialog and browse first.
- Subscriptions use the CLI you have already signed in to on your machine; no key needs to be entered in the page, and the product never reads or copies login files.
- **Test and save** first runs a real conversation and only takes effect if it succeeds; a failure does not overwrite the active configuration.
- The selected source is the one used: an unmet prerequisite fails with an error instead of silently switching to another source.
- A model API must support Chat Completions and tool calling (function calling).
- No subscription or quota is included; the corresponding service must be available to you.

**How to connect each one:**

- **Codex**: run `npm install -g @openai/codex`, then `codex login` in a terminal to sign in with your ChatGPT account. Return to **Connect AI**, click **Recheck**, and click **Test and save** once it shows as available. A Codex CLI signed in with an API key is not accepted, so a subscription cannot silently turn into pay-as-you-go billing.
- **Claude Code**: once signed in with a claude.ai subscription, Settings detects it automatically. API-key, Bedrock, and Vertex logins do not count as a subscription.
- **WorkBuddy / CodeBuddy**: run `npm install -g @tencent-ai/codebuddy-code` to install Tencent's official standalone CLI, run `codebuddy` once in a terminal to sign in (this login is separate from the WorkBuddy desktop app's), then click **Recheck** under **Connect AI**. Newer WorkBuddy desktop versions store their login encrypted and only hand it to programs WorkBuddy itself starts, so this product cannot use it and the card says it cannot use the WorkBuddy login (if you previously set WorkBuddy's location on the card, click **Restore auto-detect** after installing the standalone CLI; if you set `CODEBUDDY_BIN`, change or remove it and restart). Older desktop versions whose login can still be shared are detected directly; on Windows, an install on another drive or in a custom folder is also found through the installed-programs registry or a running WorkBuddy. If WorkBuddy still is not found (the card shows "not installed"), open WorkBuddy and click **Recheck**, or enter its installation folder on the WorkBuddy card, or set `CODEBUDDY_BIN` before starting.
- **Model API**: open **Connect AI → API access**, choose a provider, enter the API base URL, model name, and key, then click **Test and save**.

If the local status is unclear, run `scripts/doctor` (or `scripts\doctor.ps1` on Windows) for an actionable diagnosis.

<details>
<summary>Connection details, tool permissions, and LAN access</summary>

- Each research stage is a separate session with access only to five controlled tools (list files, read files, deterministic calculation, write the stage output, write the report); every built-in tool of the subscription CLIs is disabled. The product runs the completion check, identically for all four AI sources.
- Chat, research, debate, and backtesting in the interface all let the AI use the web and the product's tools. API callers can still send `executionMode: "direct"` for a single answer without tools; company research, bull/bear debate, and Agent-guided backtesting then fail with an error instead of silently degrading.
- Each subscription accepts only its own subscription login (Codex accepts only a ChatGPT login; Claude accepts only a claude.ai subscription login). API-key environment variables from your shell are not passed to the CLI, so billing cannot silently switch. Research exposes only the controlled product tools; user settings and automatic memory remain off.
- Exception: Codex reads your own global `$CODEX_HOME/AGENTS.md` (no flag can turn it off). The product sends its own instructions at a higher priority, but settings such as a name or tone in that file can still apply. The product does not load your `config.toml`.
- If WorkBuddy bundles an older CLI without a no-session-persistence flag, the entire answer runs under a disposable temporary home that is deleted afterward.
- Each subscription chat starts the corresponding local CLI; response times are not guaranteed.
- In API mode, the key persists in the current browser profile's local `localStorage` so it does not need to be entered again. It is not an OS keychain and encryption is not guaranteed, so use it only on a trusted personal computer and clear it after use on a shared machine. It is sent to the local backend per request and is not written to the repository, backend configuration, run ledger, or logs.
- Built-in provider templates: OpenAI, DeepSeek, Qwen, Zhipu GLM, Kimi, and MiMo point to each vendor's official Chat Completions endpoint, plus an untested `selfhosted` placeholder. As of October 8, 2026, none of these templates has been run through the compatibility matrix with a real key, so the interface marks them as "template, untested". Untested templates still work: structured-output requirements go into the prompt, and the product still validates every artifact itself. Only templates tested with a real key are marked "tested".
- If asked to reconnect, follow the specific error shown (not signed in, login expired, or the connection test failed); not every connection failure means the subscription has expired.

See [docs/model-access.md](docs/model-access.md) and [providers/README.md](providers/README.md).

**LAN access** (optional, off by default): from the repository root, run `VRA_LAN=1 bash scripts/start`;
in Windows PowerShell, set `$env:VRA_LAN="1"` and run `scripts/start.ps1`. Only the UI is exposed; the backend stays on loopback.
With the backend already running, `VRA_LAN=1 npm run dev --prefix desktop` also starts the UI.
**Trusted LANs only**: this shares a single-user workspace, not separate accounts. Anyone who can reach the port can operate it.
HTTP is unencrypted; API keys and research data may travel in plaintext. Never expose this port publicly or on an untrusted network.
The proxy checks the browser origin before normalizing it. Remote model endpoints still require HTTPS; loopback HTTP is supported.
See [model access and LAN boundaries](docs/model-access.md#5-自托管模型局域网与远程访问) (Chinese).

</details>

## Quick start

### Requirements

| Item | Requirement |
|---|---|
| Operating system | Windows 11, macOS, or Linux; Windows runs natively and does not require WSL |
| Node.js | ≥ 22.18; Node 24 LTS recommended |
| Python | ≥ 3.11; Python 3.12 recommended and currently verified |
| Git | To clone and update the code |
| AI | See [Supported AI](#supported-ai); setup does not install Claude Code, Codex, or WorkBuddy |

> Node must be a build with TypeScript support enabled (the official nodejs.org installers and anything installed via nvm / fnm / Volta are): `node -p process.features.typescript` should print `strip` or `transform`. Some Linux distribution packages ship Node compiled without it; starting the app or running tests then fails with `ERR_UNKNOWN_FILE_EXTENSION ".ts"` / `ERR_NO_TYPESCRIPT` — switch to an official build. `npm test` runs this check first and prints the same guidance.

### Install and start

Windows (PowerShell or Command Prompt):

```bat
git clone <repo-url> vibe-research-agent
cd vibe-research-agent
scripts\setup-windows.cmd
scripts\start.cmd
```

macOS / Linux:

```bash
git clone <repo-url> vibe-research-agent
cd vibe-research-agent
scripts/setup
scripts/start
```

- Setup (`scripts/setup` or `scripts\setup-windows.cmd`) creates `.venv`, installs Node / Python dependencies, initializes the private data directory, and runs diagnostics.
- Start (`scripts/start` or `scripts\start.cmd`) checks the installation and ports, starts the local API and the UI together, and opens [http://127.0.0.1:5930](http://127.0.0.1:5930) once both are healthy. No second terminal is needed; Ctrl+C stops both.
- Ports: the UI defaults to 5930 and the local API to 8765. If a default port is taken by another program or reserved by the system (on Windows, Hyper-V / WSL often reserve whole port ranges), start switches to a free port, says so in the terminal, and opens the actual address. If a Mive Terminal is already running, it tells you to open that one instead.
  - After a switch, the model API settings and chat history under **Connect AI** need to be set up again at the new address: they live in the browser and are kept per address. The same port conflict always leads to the same replacement port, and once the default port is free again, a restart brings back the original address and settings.
  - To pin the ports: `scripts/start --port 6930 --api-port 9765` (Windows: `scripts\start.cmd -Port 6930 -ApiPort 9765`), or set `VRA_UI_PORT` / `VRA_API_PORT`. A port you choose yourself is never swapped: if it is unavailable, start stops with an error.
- On macOS / Linux, use `scripts/start --no-open` to skip opening the browser automatically.
- Vite proxies `/api/*` locally and adds authentication on the server side. If `VRA_DATA_ROOT` is set, both processes must use the same value.

Deployment, interface, and maintenance notes are in [AGENTS.md](AGENTS.md) (Chinese). `desktop/` contains the browser frontend, not a native Mac client.

### Portable packages (Windows / macOS)

If you'd rather not install Node, Python, and Git, download the package for your computer from Releases (built by `.github/workflows/portable.yml` when a `v*` tag is pushed; no release has been published in this repository yet, so the Releases page is currently empty — use the source install below for now). Node and Python are included:

| Computer | Requires | Package |
|---|---|---|
| Windows (x64) | 64-bit Windows 10 or later | `VibeResearch-<version>-win-x64.zip` |
| Apple silicon Mac | macOS 14 or later | `VibeResearch-<version>-mac-arm64.zip` |
| Intel Mac | macOS 14 or later | `VibeResearch-<version>-mac-x64.zip` |

1. Unzip it anywhere and double-click `Start-VibeResearch.cmd` (Windows) or `Start-VibeResearch.command` (macOS). A console / Terminal window opens and your browser goes to [http://127.0.0.1:5930](http://127.0.0.1:5930) (if 5930 is taken, another port is used; go by the address shown in the window); close that window to quit.
2. The packages are not code-signed, so the first launch is blocked: on Windows, when SmartScreen says "Windows protected your PC", click "More info" → "Run anyway"; on macOS, if the developer cannot be verified, run `xattr -dr com.apple.quarantine <unzipped folder>` in Terminal and double-click again.
3. Transactions, research records, and settings are kept in the folder's `.local` (Finder hides folders whose names start with a dot; press Command+Shift+. to show them). To upgrade, unzip the new version into a new folder, copy the old folder's `.local` into it, and start from the new folder; delete the old folder once everything looks right.
4. AI setup is the same as the source install: reuse the Claude Code / Codex / WorkBuddy already signed in on your computer, or enter a model API under "接入 AI" (Connect AI).

Each package has a matching `.sha256` file for checking the download. The portable packages only open on this computer, with no LAN access; for LAN or cloud access, on Linux, or on older macOS, use the source install above.

### Remote access (cloud computer)

On a macOS / Linux cloud computer:

```bash
scripts/setup
scripts/start --remote --no-open --public-url https://<public address the platform assigns to the UI port (default 5930)>
```

Once started, the terminal prints a link carrying an access token (`https://…/?access=…`); open it in a browser to use the workbench. For the next 30 days, opening the public address directly is enough. No SSH is needed, and nothing connects back to your own computer. For running in the background, rotating the token, and other details, see [AGENTS.md](AGENTS.md) §3 (Chinese).

- Every request for pages, static assets, and the API must pass the access token first; the local API still listens only on loopback.
- **Use an https public address only**; otherwise API keys entered in the page travel in plaintext. The page must be served from the root address, not a subpath.
- Anyone with the link can use everything on that computer, so keep it to yourself; the startup log also contains the access token.
- A cloud computer usually has none of your subscription logins, so connect a model API in the page.
- In remote mode the UI port is never switched automatically, because the platform maps a fixed port: if 5930 is taken, stop whatever holds it, or use `--port` to pick a port the platform exposes.

### Upgrading from v1

- Back up your data, update the code (`git pull`), rerun setup, then choose and test a source again in **Connect AI**. There is no need to clone again.
- v1's product-specific Codex login (`.local/codex-home`) is no longer read; use your own Codex CLI signed in with `codex login`. Leave the old files on your machine, and never commit or share them.
- The source id `openai` is retired: use `cli-codex` for a ChatGPT subscription or `openai-api` for OpenAI's pay-as-you-go API. The old value fails with an error that explains the change.
- v1 command-line flags (`--engine`, `--codex-path`, and others) fail with an error that explains the replacement.
- Data from the old Mac client (`~/.vibe-research-desktop`) is not migrated into the source workspace automatically; keep it intact and never commit it to a repository. See the [source delivery notes](docs/source-delivery.md) (Chinese).

### Use VR from Claude Code / Codex / Cursor

VR provides an MCP interface. Once connected, Claude Code, Codex, Cursor, and other MCP-capable tools can fetch data through VR, start research runs, and read reports and evidence. Runs started this way are the same ones you see in the web pages.

Finish setup first, then run these from the repository folder (in Windows PowerShell, replace `"$(pwd)/orchestrator/src/mcp.ts"` with `"$PWD\orchestrator\src\mcp.ts"`).

Claude Code (add `-s user` to make it available in every folder):

```bash
claude mcp add vibe-research -- node "$(pwd)/orchestrator/src/mcp.ts"
```

Codex:

```bash
codex mcp add vibe-research -- node "$(pwd)/orchestrator/src/mcp.ts"
```

Cursor: add the following to `~/.cursor/mcp.json` (or to `.cursor/mcp.json` inside one project) and replace the path with your repository location. If Cursor says it cannot find node, replace `"node"` with the full path printed by `which node`.

```json
{
  "mcpServers": {
    "vibe-research": {
      "command": "node",
      "args": ["/path/to/vibe-research-agent/orchestrator/src/mcp.ts"]
    }
  }
}
```

Things you can ask once it is connected:

- "Use vibe-research to pull the latest broker reports and consensus estimates for 600519."
- "Use vibe-research to get one year of daily bars and key financial metrics for Tencent (00700)."
- "Use vibe-research to run a research job on 300308, then list the valuation numbers and their sources."

There are 8 tools: 7 read-only (endpoint list, fetch, run status, report, evidence, run list, knowledge file) and 1 that starts a research run (A-shares only for now). The server sends usage instructions when a client connects, and every error says whether retrying will help and what to do next.

- Research runs use this computer's **backend default AI source**; the choice made on the "Connect AI" page does not count. Set `provider.profile` in `.local/config.json` (for example `cli-claude`), or pass an environment variable when adding the server, such as `claude mcp add vibe-research -e VRA_PROVIDER=cli-claude -- node …` or `codex mcp add vibe-research --env VRA_PROVIDER=cli-codex -- node …`. Research uses the selected AI's quota.
- Fetching data and reading reports and evidence need no AI.

## Security and privacy

- When the AI reads public pages, it may use the third-party Jina Reader service. The target URL, including its query parameters, is sent to that service. Do not submit URLs containing private tokens, internal documents, or signed download credentials. Search queries are also sent to the selected search service.
- Original research documents stay on the local machine. The model receives only passages selected by server-side search.
- Keys for the backend's default provider come only from environment variables and are not written to product configuration or the repository.
- An API key entered in the browser persists in that browser profile's local `localStorage`; it is not an OS keychain and encryption is not guaranteed. It is sent through the local backend to the selected model provider only when used and is not written to backend configuration or logs.
- Chat can use product-provided web and research tools. Bounded tasks such as document extraction retain task-specific execution restrictions.
- Document citations use `[资料:<id> p.<page>]`. Missing, incorrect, or unknown citations are rejected by code.
- Research stages have no network access. The orchestrator fetches data through controlled scripts and stores
  raw responses with hashes.
- The local API binds to `127.0.0.1` by default. Write requests require authentication and JSON.
- Privacy mode (the eye icon in the upper right): turn it on before recording or taking screenshots, and amounts, share counts, and cost prices display as ••••, while percentages stay visible. It masks the screen only and does not change calculations or what is sent to the AI; chat masking works by phrasing, so some wordings may slip through.
- Update notice: once a day the app asks the GitHub API whether there is a newer stable release (retrying an hour later if a check fails), sending only the current version number. Turn it off at the bottom of the "接入 AI" (Connect AI) page, or set `VRA_UPDATE_CHECK=0` to skip the network check entirely.
- SEC contact (optional): present only if you fill it in on the "接入 AI" (Connect AI) page. It is stored in `sec-contact.json` in the data folder (this computer only, readable only by you), passed only to fetches that call the SEC, and sent in the request header to the SEC; the page shows it only in masked form. You can also set it with the `VRA_SEC_CONTACT` environment variable, which takes precedence.
- Tamper check: fingerprints of research results and ledger records are kept in `audit/chain.jsonl` in the data folder, on your computer only. It catches changes made outside the app, but not someone who can also rewrite the registry; to cover that, keep the chain head shown on the page somewhere else.
- Output is limited to data, analytical frameworks, scenario probabilities, and decision checkpoints. It does not
  provide position, sizing, target-price, or stop-loss instructions.

## Current boundaries

- Delivered as source code and as Windows / macOS portable packages, both using a local browser UI. The portable packages are not code-signed; the Apple silicon package was built and smoke-tested locally, and the Windows and Intel Mac packages are built on GitHub Actions and uploaded only after their smoke test passes. None has been validated on physical machines. The Mac client has been withdrawn since v1.2.0; the v1.1.0 DMG was removed from GitHub on September 10, 2026, while release history and source archives remain.
- None of the built-in model API templates has been tested with a real key yet (the v1-era MiMo end-to-end validation used the old engine and does not carry over); templates are not marked tested without real compatibility-matrix runs. See the [CHANGELOG](CHANGELOG.md) for what was run with the three subscriptions.
- Native Windows 11 support includes PowerShell setup/start scripts, Windows path and process handling, and the
  controlled research toolchain. CI configuration includes `windows-latest`, `macos-latest`, and `ubuntu-latest`;
  Windows runs selected cross-platform contract tests, not the entire backend suite. Physical Windows hardware and a Job Object guarantee for child-process cleanup after normal exit have not been validated.
  Windows 10 has not been validated.
- Hong Kong and US six-stage research: on October 9, 2026, one full research run each (Apple and Tencent) went through the hard tests with a Claude Code subscription. Under the current scoring the US run passes every check (142/142 report figures traced to their sources); the Hong Kong run misses one: three figures in its report genuinely cite no source. No other AI source has run Hong Kong or US research through the hard tests yet. When researching a past date for a Hong Kong company, Eastmoney overwrites older periods' announcement dates with later re-disclosure dates, so filtering by announcement date conservatively drops those periods and the trailing-four-quarter total may not be computable (it only uses less data; it never uses figures published after the research date). ADR-to-ordinary share ratios are not handled in this version.
- Remote access supports macOS / Linux only.
- Running from source requires local dependencies.

## Development and tests

### How it works

```text
Local browser workbench
Home (indices · watchlist · holdings · chat) · review · industry news · industry research · company deep dive · backtesting · document library
        │
        ▼
Research layer
183 data endpoints · six-stage research workflow · calc · validator · report archive
        │
        ▼
Local Agent Runtime and Model Provider
Route by the selected source (alternative paths, not a chain, no fallback)
├─ Claude subscription → local Claude Code CLI
├─ Codex subscription → local Codex CLI (the user's own ChatGPT login)
├─ WorkBuddy / CodeBuddy → local CodeBuddy Code CLI
└─ Model API → Chat Completions (the product runs the tool loop locally)
```

The project enforces its rules at three levels, not just in prompts:

| Layer | Components | Purpose |
|---|---|---|
| Instruction | `methodology/constitution.md` (research constitution) + `.agents/skills/` + `calc/SPEC.md` | Defines financial research discipline, procedures, and the calculation function contract, identically for every AI source |
| Execution | Controlled-tool whitelist + completion check | Research stages expose only five controlled tools, with every built-in tool of the subscription CLIs disabled; missing or invalid outputs are sent back to be fixed |
| Orchestration | orchestrator + validator + calc + gate | Enforces stages, citations, deterministic calculations, and compliance |

The Codex Harness is no longer bundled as of v2.0: the three subscriptions call the official CLIs on the user's machine,
model APIs go straight to Chat Completions, and the product implements the execution and orchestration layers itself.

### Project structure

| Path | Purpose |
|---|---|
| `desktop/` | React + Vite local browser UI |
| `orchestrator/` | Agent orchestration, validators, API, MCP, chat, document library, and report archive |
| `backtest/` | Deterministic backtest engine and tool entry point |
| `calc/` | Deterministic calculation library |
| `datasources/` | Endpoint registry, catalog, and health checks |
| `.agents/skills/` | Financial research procedures and data tools |
| `providers/` | Provider templates with no secrets |
| `methodology/` | Research constitution (`constitution.md`), the top-level discipline for research threads |
| `AGENTS.md` | Deployment, interface, and maintenance notes |
| `scripts/` | Setup, start, initialisation, and diagnostics |
| `.local/` | Private user data, configuration, reports, access token, and run artifacts; gitignored |

### Run one research job from the command line

Windows PowerShell:

```powershell
node orchestrator/src/run.ts `
  --symbol 300308 `
  --market SZ `
  --provider cli-claude `
  --python "$PWD\.venv\Scripts\python.exe"
```

macOS / Linux:

```bash
node orchestrator/src/run.ts \
  --symbol 300308 \
  --market SZ \
  --provider cli-claude \
  --python "$(pwd)/.venv/bin/python" < /dev/null
```

`--provider` picks the AI for the run: `cli-claude` / `cli-codex` / `cli-codebuddy` use a locally signed-in
subscription, and a template id such as `deepseek` uses a model API (the key comes from the environment variable the
template declares, such as `DEEPSEEK_API_KEY`). Without it, the backend default applies (`provider.profile` in
`.local/config.json` or the `VRA_PROVIDER` environment variable); if neither is set, the run fails instead of picking
one for you.

On every platform and with every AI source, the research thread has no shell, no network, and no workspace write
permission; it can only read sanitized run files, call deterministic calculations, and write the current stage
through controlled tools.

A full run depends on data scope, model response times, and validation retries; it can take tens of minutes or longer, with no fixed duration guaranteed. Progress remains visible, and results are written to
`.local/runs/<run-id>/`. Exit codes: `0` complete, `2` incomplete/stale, and `3` failed.

For Hong Kong or US companies, use `--symbol 00700 --market HK` or `--symbol AAPL --market US`; `--market` is required for both.

### Research run artifacts

- `report.md`: the final research report.
- `evidence.json`: evidence used in the run, including source, date, and raw reference.
- `calculations.json`: deterministic inputs, functions, and calculation DAGs.
- `conflicts.json`: disagreements between sources, without silent resolution.
- `manifest.json`: the AI source used and its execution guarantees, model, version, stages, status, recalled documents, and run metadata.
- `viewer.html`: a browser-readable evidence and report viewer.

### Regression checks

```bash
npm run typecheck --prefix orchestrator
npm test --prefix orchestrator

npm run typecheck --prefix desktop
npm test --prefix desktop
npm run build --prefix desktop

.venv/bin/python -m pytest calc/tests -q
.venv/bin/python -m pytest backtest/tests -q
.venv/bin/python -m pytest .agents/skills/data-access/scripts/tests -q
```

Latest local acceptance checks (November 24, 2026, v2.2.7 + full-site audit, security hardening, unified red-up/green-down & 3-state theme, on the Seoul Linux production host):

- **Security & privacy hardening**: `/auth/me` omits `admin_user` for visitors, `/product` masks host filesystem paths and raw `config_error` under proxy headers, and `vra_token` adds `; Secure` over HTTPS (guarded by `operator_boundary.test.ts`); replaced `desktop/public/og-cover.png` with a 152KB desensitized cover and removed server script paths from `close-review` footer.
- **Unified red-up / green-down convention**: upgraded `us-market-radar` generators and migrated all 516 archived HTML reports to `data-color-conv="cn"` (`--up:#f2494b` / `--down:#1fb86e`), fixed `/radar/auto-refresh.js` archive asset URL, and folded consecutive identical after-hours/closed snapshots into `<details>` groups on `/radar/`.
- **Synced 3-state theme & unified static topbar**: SPA (`Layout.tsx` desktop 3-way control + mobile cycle), static reports (`report-theme.js` / `news-theme.js`), and `/xuanxue/` (new Ink Jade dark palette) share `vr-theme` (`system` / `light` / `dark`, keeping `"system"` out of `localStorage` and listening to OS & cross-tab changes); upgraded `.report-nav` sticky 5-site switcher, docked `✦ AI 解读` into the bar, and fixed the `e.nativeEvent.isComposing` Enter-submit bug with IME composition guards.
- **Verification**: `desktop` **470/470**, backend **1422 tests (1414 pass, 8 skipped, 0 fail)**, `build-frontend.sh` + nginx reload + API service restart exit 0; all 13 public routes HTTP 200, API desensitization & `/api/chat/stream` live smoke passed, and headless Chrome re-verification across desktop and 390px mobile confirmed 0 console errors and clean screenshots. Backups live under `.local/backups/optimize-20261124/`, `sh:~/ashare-monitor/backups/optimize-20261124/`, and `/opt/xuanxue-src/.backups/optimize-20261124/`.

Previous local acceptance checks (November 14, 2026, v2.2.7 + further relaxation of web-AI limits, on the Seoul Linux production host):

- **Length**: typed-question cap 12000->24000 chars (`MAX_QUESTION`); whole message incl. page context 128000->256000 (`MAX_WITH_PAGE` and `MAX_MESSAGE_CAP` in sync); request-body cap 512KB->2MB (`CHAT_MAX_BODY`).
- **Timeout**: ordinary chat default 180s->300s (`TURN_TIMEOUT_MS`); light chat / model-direct 300s->600s (the Agent path was already 600s).
- **History**: session keeps 24->40 turns (`HISTORY_TURNS`); per-turn history truncation 16000->32000 chars; session total 200->400 (`MAX_TURNS`); frontend persisted history 40->80 entries (`MAX_PERSISTED`).
- **Tools**: per-turn tool calls 30->60 (`MAX_TOOL_CALLS_PER_TURN`); single tool result 120k->240k chars (`MAX_TOOL_RESULT_CHARS`); tool-loop soft budget 60s->180s and share-of-timeout 0.6->0.8.
- **Quota**: env daily `VRA_AI_DAILY_LIMIT_PER_IP` / `VRA_AI_DAILY_LIMIT_TOTAL` set to 0 (unlimited). **Kept**: data-source fetch quota (external-account protection, not an AI-output limit) and honesty / safety guards (no fabrication, source cross-check, no return promises).
- Tests: backend full suite **1421 tests: 1413 pass, 8 skipped, 0 fail**; desktop **470/470**; typecheck and production build exit 0. Updated three old-cap assertions with the behavior change (`light_chat` timeout/cap, `assistant_tools` oversize result, `chat` default deadline).
- Live measurement: `ai.quota.limits` = {per_ip:0, total:0}; a 24001-char question returns "question must be 1-24000 chars" (new cap enforced); a 13000-char question (over the old 12000 cap) returns a normal answer; real-browser 2/2 (composer has no maxLength hard limit and accepts 13000 chars; home streaming regression delta>=1); 6 pages / directories return 200.
- Rollback: `.local/backups/relax-more-20261114-175724/` (chat/page_context/assistant_bridge/light_chat/service/api/useAiChat/light_chat.test and env backup).

Previous-round local acceptance checks (November 14, 2026, v2.2.7 + admin-data optimization, on the Seoul Linux production host):

- **Performance (server-side snapshot cache)**: `/admin/dashboard` gained a 30-second snapshot cache keyed by days plus in-flight request coalescing (`collectAdminDashboardCached`), so multiple tabs / admins / the 60s auto-refresh share one aggregation. It returns `cache:{cached,age_sec,ttl_sec}` and the UI shows "server cache hit / fresh aggregation". Same-message measurement: 30-day cold aggregation 1.46s -> cache hit 0.005s. Tests still call the uncached `collectAdminDashboard`.
- **New "Ops patrol" section (ops)**: latest generation time / age / stale threshold for the four static report families (global news / US radar / close review / A-share intraday); A-share intraday is generated on the Shanghai host and is marked "remote" (not counted locally); divination factor refresh freshness (threshold accounts for weekends); latest backup count and age; TLS certificate expiry (loopback TLS handshake reads the peer cert with normal verification kept; on failure it honestly shows missing). Stale reports / old backups / expiring cert (<=14d warn, <=7d critical) feed the auto-check observations (`ops_*`), and the "patrol" nav item carries an alert count.
- **New exports**: the visitor table exports CSV under the current filter / sort (BOM to avoid Excel mojibake, comma/quote escaping, geo flattened); the whole dashboard exports JSON. Both are browser-side downloads; no new server endpoint.
- **Feature optimization (research drill-down)**: recent runs gained a status filter (all / complete / incomplete / failed / stale) and a direct evidence-viewer link (`/runs/:id/viewer`, via the admin-cookie read-only whitelist).
- **Architecture boundary**: Core (orchestrator) returns neutral keys and neutral alert wording; the Chinese display names of report families live in the vertical page (`OPS_REPORT_LABEL`), keeping the Core-purity ratchet at zero added industry words.
- Tests: backend full suite **1421 tests: 1413 pass, 8 skipped, 0 fail**; desktop **471/471**; both typechecks and the production build exit 0; after restart all 10 pages / directories return 200. Added `admin_ops_cache.test.ts` (8: cache hit / per-days isolation / clear reset / concurrency coalescing / ops-alert pure function / cert grading) and 4 `admin_page.test.ts` cases (CSV escaping+BOM / age formatting / ops section mapping / new UI controls).
- Real-browser (Chrome) acceptance **15/15**: ops panel four families + remote marker + backups + cert days; CSV (BOM+header verified) and JSON (with ops/cache) actually download; run filter clickable and viewer hrefs match `/runs/:id/viewer`; cache indicator visible; no horizontal overflow at 390px.
- Rollback: `.local/backups/admin-opt-20261114-132823/` (admin_dashboard.ts / api.ts / Admin.tsx / lib/admin.ts and the three test files).

Earlier-round local acceptance checks (November 14, 2026, v2.2.7 + original-author information cleanup, on the Seoul Linux production host):

- **Cleanup scope (author information visible or fetchable by site visitors, two places)**: (1) Update channel - the three constants in backend `update_check.ts` pointed at the upstream repository and was subsequently switched to self-hosted. The "see what changed" external link was removed entirely from the top update banner and the Settings update-notice card (version text and upgrade steps remain). This deployment additionally sets `VRA_UPDATE_CHECK=0` to stop network checks, and the cached upstream release info in `.local/update.json` was cleared. (2) Divination knowledge base - the publicly fetchable `xuanxue/yijing_kb.json` contained links to an external compiler repository (classicsSources and the Shuogua sourceUrl); the source chain `/opt/xuanxue-src/_ref/build_classics.js` was edited, rebuilt and republished to site/, public/ and dist/ (including .gz/.br). Source wording now reads "received text of the Zhou Yi Ten Wings (public-domain classical commentary)" plus the Chinese Wikisource verification source.
- **Kept unchanged**: third-party library license notices (Meta / Remix / Baidu / Microsoft, legally required); same-name people in news content (cricketer Simon Harmer), the source name "开源中国", stock names "新开源 / 恒拓开源"; upstream historical attribution in repository docs - none of these are website-presented content.
- **Ratchets**: `ui_boundary.test.ts` gained "site carries no original-author identifiers", a full-text scan of desktop/src, public and dist (historical author identifiers and contact links); `update_notice.test.ts` gained "update notice carries no external release-page link", and the old external-link rel assertion was updated with the behavior change to "no external link at all".
- Tests: backend full suite **1413 tests: 1405 pass, 8 skipped, 0 fail**; desktop **467/467**; both typechecks and the production build exit 0; after restarting the API, all 9 pages / directories return 200.
- Real-browser (Chrome) acceptance **13/13**: after admin login the Settings update-notice card shows "disabled via environment variable VRA_UPDATE_CHECK=0, no network checks", its checkbox is disabled, the page has no github external link and no "see what changed"; the learn page today card renders; the divination pick cards show hexagram text and no visible "open-iching"; the live KB has no external author links, classics and all 15 cases intact, .gz/.br match the source; the home page shows no update banner and AI answers still stream (SSE deltas arriving in batches).
- Field-by-field diff of the KB before/after rebuild shows only 4 differences (source name / source URL / build timestamp); all 64 hexagram line texts, commentaries, cases and scores are untouched.
- Rollback: `.local/backups/author-clean-20261114-124818/` (env backup, update.json, changed backend/frontend files, xuanxue source chain and the three published copies).
- **Follow-up revision (same day 2026-11-14, deployer decision: keep the update channel)**: item 1 (update channel) of the cleanup scope above is **reverted** per the deployer: the update channel was temporarily pointed to the upstream repository in an earlier revision. Restored the three `update_check.ts` constants and the "see what changed" external link in the top banner / settings card, and removed `VRA_UPDATE_CHECK=0` to re-enable network checks (`.local/update.json` repopulated on next check). **The divination knowledge-base cleanup (item 2) is retained unchanged.** The author ratchet was narrowed to guard only the knowledge-base compiler links (external compiler links) and "contact author" in frontend / static / build artifacts; it no longer constrains the backend update channel's runtime reference to upstream. Re-verified: backend 1421 tests 1413 pass 8 skipped 0 fail, desktop 470/470, typecheck and build exit 0; update API `env_disabled:false`, `latest.url` pointed to an external release link; real-browser 4/4 (settings card no longer shows env-disabled, checkbox clickable); KB still free of external author links. Rollback backup remains `.local/backups/author-clean-20261114-124818/` (this revision restored the five update-channel files from it).
- Side observation (unchanged, left to the deployer): `og-cover.png` is a product share image containing a screenshot of real watchlist / holdings, publicly visible.

Older-round local acceptance checks (November 14, 2026, v2.2.7 + site-wide AI streaming customization, on the Seoul Linux production host):

- **Site-wide streaming AI output**: new `/api/chat/stream` SSE channel (same auth / daily quota / report recall / gate rules as `/chat`; delta / thinking / tool / done / error events, 5 s heartbeat, `X-Accel-Buffering: no`); transport-level `chatCompletionStream` handles SSE framing, tool_calls assembled across deltas, optional `[DONE]`, and whole-JSON fallback for endpoints without streaming. Every frontend AI entry now streams: home chat, bottom console, per-page drawer (takeover restores already-streamed text), news digests, daily review, note reflection audit, and all six divination picker entries; thinking / tool progress is visible and the streaming cursor clears on completion. Legacy `/chat` and senders without delta callbacks behave exactly as before.
- **New "AI interpret" panel on all four static report families** (global news / US radar / A-share intraday / close review, including every archived page): mounted via the shared `report-theme.js`, reads the page title and body as context, three quick questions plus free follow-ups (carrying a recent Q&A excerpt), streamed rendering; light / dark follows the report theme. The radar archive-index generator (`us-market-radar/server/publish.py`) gained the unified shell (back link + theme + AI) and was republished, so `/radar/` now matches the other three families.
- **Private-deployment restriction relaxation**: new `VRA_AI_NUMBER_GATE=off` switch (set on this site; report / debate number checks unaffected) stops prompting the model to self-censor numbers; typed-question limit 4000→12000 chars, whole-message limit 64000→128000 chars (request body cap raised to 512 KB accordingly); direct / light chat timeout 120 s→300 s; divination / digest / review prompts now allow directional judgments while keeping verbatim citation, no fabrication, no return promises, and the "divination scores have no predictive power" honesty premise. Redline semantics unchanged: deployments with the redline on never receive live deltas, only the final gated reply.
- **Faster chat answers (user-visible "deep thinking" switch, same round)**: a visible switch in the composer (shared by home chat / bottom console / per-page drawer), in the report AI panel header, and in the divination page tab bar; preference key `vr-ai-thinking` shared site-wide, **default ON** (the deployment never turns thinking off for the user). When off, requests carry `thinking:"off"`. Precedence: explicit per-request choice > deployment default (`VRA_AI_THINKING`, tool-free Q&A only) > on; invalid values return `bad_thinking` without sending. Quality guards: with the deployment default off, tool-using Agents still keep thinking (thinking-off was caught trusting a "Saturday close" spam post); when the user explicitly switches off, the Agent respects it (informed choice) and the switch subtitle states "source scrutiny reduced"; the Agent prompt gained a web-source cross-check discipline. With the switch off, same-message site-level long-context time-to-first-token 11.5 s/13.8 s → 3.6 s/3.1 s, whole turn 20.0 s/21.1 s → 8.6 s/7.7 s; after restoring default ON, the trap question re-verified the Agent answers "Saturday closed, last trading day Friday closed 3634.35" (209 thinking events). Strict endpoints returning 400 for the thinking field get one automatic retry without it. Connection reuse measured at ~70 ms per handshake — not worth touching the audited network guard, explicitly not done.
- Tests: full backend suite **1412 tests: 1404 passed, eight skipped (physical-Windows-only), zero failed**; desktop **466/466**; frontend and backend typechecks and the production build passed. Added twelve `chat_stream.test.ts` regressions (SSE deltas / reasoning / tool-call assembly / missing DONE / whole-JSON fallback / error semantics / redline-gated passthrough / number-gate switch / thinking-switch precedence with 400 fallback / invalid thinking value rejected / API-level SSE shape and auth) and three `thinking_pref.test.ts` tests (default on / storage-denied falls back to quality / composer switch rendering); length-boundary, light-chat timeout, number-gate and send-path ratchets updated with the behavior change (boundaries read from the constants); Core-purity wording uses non-industry terms.
- Post-deploy automated checks: /health reports 2.2.7 and /update reports up to date; all seven pages (home, admin, four report families, divination picker) return 200. Public-URL SSE smoke: direct mode 33 deltas, first at 5.0 s / last at 6.1 s (proving incremental delivery, not a buffered whole); agent mode 21 deltas + 193 thinking events + 22 tool events with a real data-backed answer; legacy /chat replied in 2.4 s.
- Real-browser (Chrome) acceptance **10/10**: home chat streams (0→140 chars over 4.2 s); radar archive index shows the unified shell (light default + back link); radar AI panel streams an interpretation (74 samples, 3188 chars over 61.8 s, including a visible "deep thinking" state during the long reasoning phase) and streams follow-ups; close-review AI entry present; divination AI comparison streams (54 samples, 2271 chars); at 390 px the panel has no horizontal overflow (366 px wide) and the smallest text is 12.5 px. Second-round switch acceptance **13/13**: all three switches default on, toggleable, request-body thinking field follows the switch (off/on each evidenced), cross-page preference sync and persistence, no 390 px overflow with the switches added; default-on same-message time-to-first-token 10.7 s (193 thinking events), report panel first content 4.1 s with thinking switched off.
- Not rerun this round: physical Windows, all external data endpoints, complete research workflows. Debate / guided tools are structured stage artifacts (not chat prose) and keep stage-level delivery.
- Rollback path: `.local/backups/ai-stream-20261114-095752/` holds every affected pre-change file plus the env backup — restore the files, drop the `VRA_AI_NUMBER_GATE` line, restart the API and rebuild the frontend; divination source backup lives in `/opt/xuanxue-src/.backups/ai-stream-20261114/`.

Previous local acceptance checks (November 14, 2026, v2.2.7, on the Seoul Linux production host):

- Synced the five upstream v2.2.7 fixes (#59: CodeBuddy large output now goes to a temp file; standalone CLI no longer forced onto the WorkBuddy lite bundle; --port 0 when supported; run-page CSP allows same-site navigation; agent temp workspaces removed on service stop). Site-specific customizations and the admin dashboard are unchanged. Upstream patches were applied per file (manual / three-way), not via a whole-repo pull.
- Full backend suite: **1400 tests: 1392 passed, eight skipped (physical-Windows-only), zero failed**; frontend and backend typechecks passed. No frontend source changes this round, so no frontend rebuild (the version is read at runtime from orchestrator/package.json).
- All seven new upstream regression tests pass: complete answers after a 300 KB write followed by immediate exit (CodeBuddy/Claude), the 4 MB cap still enforced, no lite bundle on standalone CLIs, both --port help variants, run-page CSP allowing same-site navigation without scripts, and temp-workspace removal on SIGTERM.
- Post-deploy automated checks: /health reports 2.2.7 and /update reports up to date; all seven pages (home, admin, four report pages, divination stock picker) return 200; the site AI smoke test (/chat, direct mode) replied normally in 4.6 s; the live /ui CSP now includes allow-same-origin while still forbidding scripts.
- Also fixed four pre-existing test failures unrelated to the upgrade (baseline separated against the pre-upgrade snapshot first): archived and removed 26 macOS ._ metadata junk files (NUL/UTF-8 hygiene); made the admin_dashboard API fixture dates dynamic (the fixed dates had slid out of the days=7 window); updated the ui_boundary assertions to the 2026-11-02 non-blocking-first-paint behavior change and added ratchets.
- Not rerun this round: physical Windows, all external data endpoints, complete research workflows; no real CodeBuddy subscription environment (also unverified in the upstream release record).

Previous release's local acceptance checks (October 31, 2026, v2.2.6, on macOS; historical record, excluded from this round's acceptance counts):

- Synced upstream v2.2.5 (#56: bundled WorkBuddy CLI cannot borrow the login) and v2.2.6 (garbled legacy data fetches on Chinese Windows); this deployment's site-specific customizations and admin dashboard are unchanged.
- Full backend suite: **1374 tests: 1366 passed, eight skipped (physical-Windows-only), zero failed**; desktop: **432/432**; frontend and backend typechecks passed; production build passed. The counts are higher than upstream's release record because of site-only features and admin dashboard tests.
- The new regressions are active: #56 cases for tokenless accounts, empty accounts, symlinks and login loss mid-conversation all pass; legacy fetches emit UTF-8 through a `PYTHONIOENCODING=gbk` pipe, and Chinese titles parse correctly.
- Physical Windows, all external data endpoints, and complete research workflows were not rerun this round; behaviour boundaries of the two upstream fixes follow upstream release records.

Previous release's local acceptance checks (October 26, 2026, v2.2.4, on macOS; historical record, excluded from this round's acceptance counts):

- Full backend suite: **1289 tests: 1281 passed, eight skipped, zero failed**; desktop: **351/351**; frontend and backend typechecks passed.
- The #56 fix had two independent GPT-6.1 Sol reviews. The two P2 findings from the first round were fixed, and the follow-up review found no issues. Six regression tests were added. Fake CLIs reproduced the case where the standalone CLI was logged out and the bundled CLI was logged in: before the fix, it reported no login; after the fix, it connected through the bundled CLI.
- Local Python tests, external data endpoints, complete research workflows, and physical Windows hardware were not rerun this round. Python tests run in CI. The #56 fix was not retested with a real logged-in WorkBuddy account.

Historical local acceptance checks (October 23, 2026, v2.2.3, on macOS; excluded from this round's acceptance counts):

- Official WorkBuddy desktop CLI **2.161.0**: the production login probe returned `ready`, and one real minimal conversation with no tools returned `WB2161_OK` in about 6.8 seconds. The old bundled CLI 2.137.1 and the exact standalone npm CLI version 2.161.0 also returned `ready`. The real account responses included a token; the tokenless structure is covered by a controlled CLI through the production entry points, not by a real tokenless account test.
- Adapter file: **57 tests: 54 passed, three physical-Windows tests skipped**. The first full backend run reported **1280 tests: 1271 passed, eight skipped, one failed**. The only failure was a temporary `[Unreleased]` heading conflicting with the version-consistency check; that test passed on its own after the heading was corrected. The version-consistency check also passed after the v2.2.3 version update; the full backend suite was not rerun.
- desktop: **351/351**, with the production build passing; frontend and backend typechecks passed. All three independent GPT-6.1 Sol reviews of the compatibility fix returned PASS, with no new or worsened P1/P2/P3 findings. See the [CLI 2.161.0 compatibility report](docs/workbuddy-cli-2.161.0-compatibility-2026-10-23.md) (Chinese) for evidence.
- Python, every external data endpoint, complete research workflows, and physical Windows hardware were not rerun this round. The older checks and business runs below are historical evidence only.

Historical local acceptance checks (October 18, 2026, before the v2.2.2 release, on macOS; excluded from this round's acceptance counts):

- orchestrator: `npm test` on Node 26 reported **1275 tests: 1266 passed, eight Windows-only tests skipped**; one timing-sensitive test timed out while the machine was under heavy load, and its file passed in full when rerun on its own; typecheck passed.
- desktop: **351/351**, with typecheck and production build passing (the build prints only Vite's chunk-size notice); Python (calculation library 311, backtest 583, data scripts 580): **1474/1474**; mypy passed on 106 files.
- Report number check (done before the v2.2.1 release; v2.2.2 did not change that part): rerun against nine local historical reports, nothing was masked; randomly made-up numbers were wrongly accepted as sourced 11 times out of 2,700 (0.41%).
- Two independent read-only code audits before the v2.2.0 release (Codex 6.1 Sol and Opus 5.5): 11 real issues after de-duplication, all fixed. The four fixes in v2.2.1 came from the release audit when Vibe AStock merged v2.2.0; the fix patch then got its own independent review (Opus 5.5), and all six issues it found were fixed. The Windows fixes ported back in v2.2.2 were audited before the Vibe AStock v2.1.1 release (Codex 6.1 Sol); the ported patch got another audit (Codex 6.1 Sol), which found that private-file lockdown missed deny rules and the file owner, and a review of that fix patch found no new serious or moderate issues. Every fix has a reverse check (undo the fix and the test must fail).
- v2.2.2 fixes Windows problems, but no Windows hardware was available: the Windows-specific tests run only on GitHub's Windows runner (which runs as administrator), and all five private-file tests actually ran there; lockdown when not running as administrator, real launches of npm-installed Claude Code / CodeBuddy, the 5-second cancel confirmation and the delete retries were not tested; the flashing-window fix (hiding child-process windows) has no test that can check it and was not tried on Windows.
- The backtest page was run once for real with a Claude Code subscription in the previous release (v2.1.0: an equal-weight Kweichow Moutai + CATL portfolio, 2019–2025 moving-average crossover, vs. the CSI 300). v2.2.0 changed end-of-backtest settlement; that is covered by tests and was not rerun live.
- Live research runs with the three subscriptions are listed in the v2.0.0 entry of the [CHANGELOG](CHANGELOG.md). That round did not rerun every external data endpoint or physical Windows hardware.
- Historical business validation remains in [M40 acceptance](docs/发布候选与隐私验收_M40_2026-09-07.md) (Chinese), not as full business acceptance of this revision.

Project rule: test each completed component; for significant changes, run one independent review (Opus 5), verify every
finding, fix valid issues, and re-verify the affected scope. A component is not described as complete and is not
committed or pushed before that loop closes.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

<details>
<summary>Compare with the previous release, v1.2.0</summary>

The baseline is the v1.2.0 release notes (historical). All changes are listed in the [CHANGELOG](CHANGELOG.md).

| Area | v1.2.0 | v2.2.7 |
|---|---|---|
| AI foundation | Bundled Codex Harness (Codex SDK 0.153.4) | No longer bundled; the three subscriptions call the official CLIs on the user's machine, and model APIs go straight to Chat Completions |
| Codex subscription | Product-specific login (`.local/codex-home`) | The user's own Codex CLI signed in with `codex login` (ChatGPT account), on equal footing with Claude Code and WorkBuddy |
| Model API | The Agent required a Responses API endpoint or a gateway; direct mode only for verified templates | Chat Completions throughout, with the product running the tool loop; templates point to official endpoints and are honestly marked "untested" |
| Research execution | Hooks on macOS / Linux, controlled MCP on Windows | Five controlled tools only, on every platform and with every AI source; the product runs the completion check |
| Where it runs | Local only | Can also run on a cloud computer and be opened remotely through a link with an access token (remote mode) |
| `AGENTS.md` | The research constitution | The research constitution moved to `methodology/constitution.md`; `AGENTS.md` now holds deployment, interface, and maintenance notes |
| Data endpoints | 183 in 36 layers | 183 in 36 layers (synced with a-stock-data v3.10.2) |
| Installation | Source install (Mac client withdrawn) | Source install, plus Windows / macOS portable packages |
| Update notice | None | Checks the latest GitHub release once a day and shows a one-line notice at the top of the page |

See [Current boundaries](#current-boundaries) for what has and has not been validated.

</details>

## Disclaimer

This project produces research data, analytical frameworks, scenario probabilities, and decision checkpoints only.
It does not provide investment-action instructions. Nothing produced by this project is investment advice.
Third-party public data may be delayed, incomplete, or wrong. Users are responsible for verification, decisions,
and compliance with each data source's terms.

## License

This repository is licensed under the [MIT License](LICENSE).

**Brand:** Mive Terminal (https://mive.top)
