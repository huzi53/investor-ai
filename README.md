# Investor AI

**Ask a question about a company and get an answer where every number links to the official report it came from.**

![Maybank's key figures, each with a link to its report.](assets/readme/screen.jpg)

*Shown without a Claude key: the figures and links are real, and the written answer is switched off.*

> **Working demo, not a live service, and not investment advice.** It never tells you to buy, sell or hold. The checkout and sign-in are practice only: nothing is charged and nobody is contacted.

- **The AI never types a figure.** It picks a fact, and the page puts in the number from the company's own filing with a link. Money, percentages, decimals and large numbers the AI types itself are removed.
- **US companies:** read live from [SEC EDGAR](https://www.sec.gov/edgar).
- **5 Malaysian companies:** Maybank, Public Bank, CIMB, Tenaga and Petronas Chemicals, key figures for 2024 and 2025 from their published reports.
- **"Should I buy it?"** gets a comparison, each company's own risks and questions to ask a licensed adviser.

## Try it

You need [Node.js](https://nodejs.org) 22.13 or newer.

1. Get the code:
   ```
   git clone https://github.com/huzi53/investor-ai
   cd investor-ai
   npm install
   ```
2. Make a file called `.dev.vars` in the folder. The SEC asks every app for a contact email. The Claude key is optional: without it you still see the real figures and links.
   ```
   SEC_CONTACT_EMAIL=you@example.com
   ANTHROPIC_API_KEY=
   ```
3. Run `npm run dev` and open http://127.0.0.1:8790

**Don't put it online as it is.** The free-question limit is easy to reset. A daily limit of 200 AI answers is built in, but it needs your own Cloudflare D1 database (see `wrangler.toml`).

**Tests:** `npm test`. With the site running: `npm run checks`

## Credits

Made by **Huzi**. Not affiliated with the SEC or any company shown. Fonts: Instrument Sans and Newsreader (their licences are in `public/fonts/`).
