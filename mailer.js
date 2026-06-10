require('dotenv').config();
const { Resend } = require('resend');
const Anthropic = require('@anthropic-ai/sdk');
const YahooFinance = require('yahoo-finance2').default;
const yahooFinance = new YahooFinance();

const resend = new Resend(process.env.RESEND_API_KEY);
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const WATCHLIST = ['AAPL', 'TSLA', 'NVDA', 'MSFT', 'AMZN'];
const RECIPIENTS = ['haimac9198@gmail.com', 'Fati.hasan.waa@gmail.com'];

function formatPrice(n) {
  if (!n) return 'N/A';
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatCap(n) {
  if (!n) return 'N/A';
  if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  return '$' + (n / 1e6).toFixed(2) + 'M';
}

function verdictColor(v) {
  if (v === 'Strong Buy') return '#00d4aa';
  if (v === 'Buy') return '#00a882';
  if (v === 'Hold') return '#f0b400';
  if (v === 'Sell') return '#ff6b35';
  return '#ff4d6d';
}

async function analyzeStock(ticker) {
  const [quote, summary] = await Promise.all([
    yahooFinance.quote(ticker),
    yahooFinance.quoteSummary(ticker, {
      modules: ['assetProfile', 'financialData'],
    }),
  ]);

  const stockData = {
    name: quote.longName || quote.shortName,
    ticker: quote.symbol,
    price: quote.regularMarketPrice,
    change: quote.regularMarketChangePercent?.toFixed(2),
    high52: quote.fiftyTwoWeekHigh,
    low52: quote.fiftyTwoWeekLow,
    marketCap: quote.marketCap,
    pe: quote.trailingPE?.toFixed(2),
    targetPrice: summary?.financialData?.targetMeanPrice,
  };

  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 512,
    messages: [
      {
        role: 'user',
        content: `You are a financial analyst. Analyze this stock and respond ONLY in this exact JSON format:
{
  "verdict": "Strong Buy" or "Buy" or "Hold" or "Sell" or "Strong Sell",
  "score": number from 1 to 10,
  "summary": "One sentence about this stock today"
}
Stock data: ${JSON.stringify(stockData)}`,
      },
    ],
  });

  const raw = message.content[0].text.trim().replace(/```json|```/g, '').trim();
  const analysis = JSON.parse(raw);
  return { stock: stockData, analysis };
}

function buildEmailHtml(results, date, topPick) {
  const topStock = topPick.stock;
  const topAnalysis = topPick.analysis;

  const topSection = `
    <div style="background:linear-gradient(135deg,#003d2e,#002d44);border:1px solid #00d4aa;border-radius:14px;padding:24px;margin-bottom:24px;">
      <div style="font-size:0.75rem;text-transform:uppercase;letter-spacing:1px;color:#00d4aa;margin-bottom:8px;">Today's Top Pick</div>
      <div style="font-size:2rem;font-weight:800;color:#fff;">${topStock.ticker}</div>
      <div style="color:#8a9bbf;font-size:0.9rem;margin-bottom:12px;">${topStock.name}</div>
      <div style="font-size:1.4rem;font-weight:700;color:#fff;margin-bottom:4px;">${formatPrice(topStock.price)}</div>
      <div style="margin-bottom:14px;">
        <span style="background:#00d4aa22;color:#00d4aa;padding:6px 16px;border-radius:100px;font-weight:700;font-size:0.95rem;">${topAnalysis.verdict} · ${topAnalysis.score}/10</span>
      </div>
      <p style="color:#b0bcd4;font-size:0.95rem;line-height:1.6;margin-bottom:10px;">${topAnalysis.reason}</p>
      <p style="color:#6b7a99;font-size:0.85rem;">Target Price: ${formatPrice(topStock.targetPrice)}</p>
    </div>`;

  const rows = results.map(({ stock, analysis }) => {
    const change = parseFloat(stock.change);
    const changeColor = change >= 0 ? '#00d4aa' : '#ff4d6d';
    const changeText = (change >= 0 ? '+' : '') + change + '%';
    const isTop = stock.ticker === topStock.ticker;

    return `
      <div style="background:#0f1623;border:1px solid ${isTop ? '#00d4aa' : '#1e2d45'};border-radius:12px;padding:20px;margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
          <div>
            <span style="font-size:1.1rem;font-weight:800;color:#e0e6f0;">${stock.ticker}</span>
            ${isTop ? '<span style="background:#00d4aa22;color:#00d4aa;font-size:0.7rem;font-weight:700;padding:2px 8px;border-radius:100px;margin-left:8px;">TOP PICK</span>' : ''}
            <span style="color:#6b7a99;font-size:0.82rem;margin-left:6px;">${stock.name}</span>
          </div>
          <div style="text-align:right;">
            <div style="font-size:1.1rem;font-weight:700;color:#e0e6f0;">${formatPrice(stock.price)}</div>
            <div style="color:${changeColor};font-weight:600;font-size:0.85rem;">${changeText} today</div>
          </div>
        </div>
        <div style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <span style="background:${verdictColor(analysis.verdict)}22;color:${verdictColor(analysis.verdict)};padding:5px 12px;border-radius:100px;font-weight:700;font-size:0.85rem;">${analysis.verdict} · ${analysis.score}/10</span>
          <span style="color:#8a9bbf;font-size:0.82rem;">Target: ${formatPrice(stock.targetPrice)}</span>
        </div>
        <p style="color:#b0bcd4;font-size:0.88rem;margin-top:8px;line-height:1.5;">${analysis.summary}</p>
      </div>`;
  }).join('');

  return `
<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#080c14;font-family:'Segoe UI',sans-serif;">
  <div style="max-width:600px;margin:0 auto;padding:30px 20px;">

    <div style="text-align:center;margin-bottom:28px;">
      <h1 style="font-size:2rem;font-weight:800;background:linear-gradient(135deg,#00d4aa,#0099ff);-webkit-background-clip:text;-webkit-text-fill-color:transparent;">TradeIQ</h1>
      <p style="color:#6b7a99;margin-top:6px;">Daily Market Briefing · ${date}</p>
    </div>

    ${topSection}

    <div style="font-size:0.75rem;text-transform:uppercase;letter-spacing:1px;color:#6b7a99;margin-bottom:12px;">Full Watchlist</div>
    ${rows}

    <p style="text-align:center;color:#3a4a66;font-size:0.75rem;margin-top:24px;">This is not financial advice. For educational purposes only.</p>
  </div>
</body>
</html>`;
}

async function sendDailyReport() {
  console.log('Generating daily market report...');

  const results = [];
  for (const ticker of WATCHLIST) {
    try {
      const result = await analyzeStock(ticker);
      results.push(result);
      console.log(`Analyzed ${ticker}`);
    } catch (err) {
      console.error(`Failed to analyze ${ticker}:`, err.message);
    }
  }

  // Pick top stock — ask Claude which one to buy today
  const summary = results.map(r => `${r.stock.ticker}: score ${r.analysis.score}, verdict ${r.analysis.verdict}`).join('\n');
  const pickMsg = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 256,
    messages: [{
      role: 'user',
      content: `Based on these stock scores, pick the single best one to buy today and respond ONLY in this JSON format:
{"ticker": "TICKER", "reason": "2 sentences explaining why this is today's top pick"}
Stocks:\n${summary}`,
    }],
  });
  const pickRaw = pickMsg.content[0].text.trim().replace(/\`\`\`json|\`\`\`/g, '').trim();
  const pick = JSON.parse(pickRaw);
  const topPick = results.find(r => r.stock.ticker === pick.ticker) || results[0];
  topPick.analysis.reason = pick.reason;

  const date = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const html = buildEmailHtml(results, date, topPick);

  await resend.emails.send({
    from: 'TradeIQ <onboarding@resend.dev>',
    to: RECIPIENTS,
    subject: `TradeIQ Morning Briefing · ${date}`,
    html,
  });

  console.log('Daily report sent successfully!');
}

module.exports = { sendDailyReport };
