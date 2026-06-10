require('dotenv').config();
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');
const YahooFinance = require('yahoo-finance2').default;
const yahooFinance = new YahooFinance();
const cron = require('node-cron');
const { sendDailyReport } = require('./mailer');

const app = express();
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.use(express.json());
app.use(express.static('public'));

app.post('/analyze', async (req, res) => {
  const { ticker } = req.body;

  if (!ticker) return res.status(400).json({ error: 'Please provide a stock ticker.' });

  try {
    const [quote, summary] = await Promise.all([
      yahooFinance.quote(ticker.toUpperCase()),
      yahooFinance.quoteSummary(ticker.toUpperCase(), {
        modules: ['assetProfile', 'financialData', 'recommendationTrend'],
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
      volume: quote.regularMarketVolume,
      industry: summary?.assetProfile?.industry,
      sector: summary?.assetProfile?.sector,
      targetPrice: summary?.financialData?.targetMeanPrice,
      recommendation: summary?.financialData?.recommendationKey,
    };

    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 1024,
      messages: [
        {
          role: 'user',
          content: `You are a sharp financial analyst. Analyze this stock and respond ONLY in this exact JSON format with no extra text:

{
  "verdict": "Strong Buy" or "Buy" or "Hold" or "Sell" or "Strong Sell",
  "score": a number from 1 to 10,
  "summary": "One punchy sentence about this stock right now",
  "analysis": "3-4 sentences analyzing the stock's current position, performance, and outlook",
  "pros": ["pro 1", "pro 2", "pro 3"],
  "cons": ["con 1", "con 2", "con 3"],
  "risk_level": "Low" or "Medium" or "High",
  "time_horizon": "Best for short-term or long-term investing and why in one sentence"
}

Stock data: ${JSON.stringify(stockData)}`,
        },
      ],
    });

    const raw = message.content[0].text.trim().replace(/```json|```/g, '').trim();
    const analysis = JSON.parse(raw);
    res.json({ stock: stockData, analysis });
  } catch (err) {
    console.error(err);
    if (err.message?.includes('No fundamentals data')) {
      return res.status(400).json({ error: 'Ticker not found. Try a valid one like AAPL or TSLA.' });
    }
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Price chart - 30 days historical data
app.get('/chart/:ticker', async (req, res) => {
  try {
    const end = new Date();
    const start = new Date();
    start.setDate(start.getDate() - 30);
    const data = await yahooFinance.chart(req.params.ticker.toUpperCase(), {
      period1: start,
      period2: end,
      interval: '1d',
    });
    const quotes = data.quotes.map(q => ({ date: q.date, close: q.close }));
    res.json(quotes);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// News for a ticker
app.get('/news/:ticker', async (req, res) => {
  try {
    const result = await yahooFinance.search(req.params.ticker.toUpperCase());
    const news = (result.news || []).slice(0, 5).map(n => ({
      title: n.title,
      publisher: n.publisher,
      link: n.link,
      time: n.providerPublishTime,
    }));
    res.json(news);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Compare two stocks
app.post('/compare', async (req, res) => {
  const { ticker1, ticker2 } = req.body;
  if (!ticker1 || !ticker2) return res.status(400).json({ error: 'Provide two tickers.' });

  try {
    async function getStock(ticker) {
      const [quote, summary] = await Promise.all([
        yahooFinance.quote(ticker.toUpperCase()),
        yahooFinance.quoteSummary(ticker.toUpperCase(), { modules: ['financialData'] }),
      ]);
      return {
        name: quote.longName || quote.shortName,
        ticker: quote.symbol,
        price: quote.regularMarketPrice,
        change: quote.regularMarketChangePercent?.toFixed(2),
        pe: quote.trailingPE?.toFixed(2),
        marketCap: quote.marketCap,
        targetPrice: summary?.financialData?.targetMeanPrice,
      };
    }

    const [stock1, stock2] = await Promise.all([getStock(ticker1), getStock(ticker2)]);

    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 1024,
      messages: [{
        role: 'user',
        content: `You are a financial analyst. Compare these two stocks and respond ONLY in this exact JSON format with no extra text:
{
  "winner": "${ticker1.toUpperCase()} or ${ticker2.toUpperCase()}",
  "reason": "2-3 sentences explaining which is the better buy and why",
  "stock1": { "verdict": "Buy or Hold or Sell", "score": 1-10, "summary": "one sentence" },
  "stock2": { "verdict": "Buy or Hold or Sell", "score": 1-10, "summary": "one sentence" }
}
Stock 1: ${JSON.stringify(stock1)}
Stock 2: ${JSON.stringify(stock2)}`,
      }],
    });

    const raw = message.content[0].text.trim().replace(/```json|```/g, '').trim();
    const analysis = JSON.parse(raw);
    res.json({ stock1, stock2, analysis });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

app.listen(3000, () => console.log('Server running at http://localhost:3000'));

// Morning briefing at 9am every weekday
cron.schedule('0 9 * * 1-5', () => {
  sendDailyReport().catch(console.error);
});

// End of day recap at 4pm every weekday
cron.schedule('0 16 * * 1-5', () => {
  sendDailyReport().catch(console.error);
});

// Also expose a manual trigger endpoint for testing
app.post('/send-report', async (req, res) => {
  try {
    await sendDailyReport();
    res.json({ success: true, message: 'Report sent!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
