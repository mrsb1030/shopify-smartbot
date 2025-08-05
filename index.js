// shopify_smartbot_app/backend/index.js

const express = require('express');
const session = require('express-session');
const axios = require('axios');
const crypto = require('crypto');
const bodyParser = require('body-parser');
const dotenv = require('dotenv');
const fs = require('fs');
const { Resend } = require('resend');
dotenv.config();

const app = express();
app.use(bodyParser.json());

app.use(session({
  secret: process.env.SESSION_SECRET || 'smartbot_secret',
  resave: false,
  saveUninitialized: false
}));

const resend = new Resend(process.env.RESEND_API_KEY);

const CONFIG_PATH = __dirname + '/automationConfig.json';

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return {
      highValueThreshold: 200,
      repeatBuyerCount: 2,
      abandonedCartValue: 150,
      dailySalesMin: 100,
      toggles: {
        highValue: true,
        expressShipping: true,
        repeatBuyer: true,
        abandonedCart: true,
        dailySales: true,
        urgentShipping: true,
        vipTag: true,
        wholesaleCode: true,
        weeklySummary: true
      }
    };
  }
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

let automationConfig = loadConfig();

// 📦 Step 4: Shopify OAuth Callback + Webhook Registration
const SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY;
const SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET;
const SCOPES = 'read_orders,read_customers,write_customers,read_products,read_inventory';
const HOST = process.env.HOST || 'http://localhost:3000';

app.get('/install', (req, res) => {
  const shop = req.query.shop;
  if (!shop) return res.status(400).send('Missing shop parameter');

  const redirectUri = `${HOST}/auth/callback`;
  const installUrl = `https://${shop}/admin/oauth/authorize?client_id=${SHOPIFY_API_KEY}&scope=${SCOPES}&redirect_uri=${redirectUri}`;
  res.redirect(installUrl);
});

app.get('/auth/callback', async (req, res) => {
  const { shop, code, hmac } = req.query;

  const params = { ...req.query };
  delete params['hmac'];
  delete params['signature'];
  const message = Object.keys(params).sort().map(key => `${key}=${params[key]}`).join('&');
  const generatedHash = crypto.createHmac('sha256', SHOPIFY_API_SECRET).update(message).digest('hex');

  if (generatedHash !== hmac) {
    return res.status(400).send('HMAC validation failed');
  }

  try {
    const tokenRes = await axios.post(`https://${shop}/admin/oauth/access_token`, {
      client_id: SHOPIFY_API_KEY,
      client_secret: SHOPIFY_API_SECRET,
      code
    });

    const accessToken = tokenRes.data.access_token;
    req.session.shop = shop;
    req.session.accessToken = accessToken;

    // ✅ Register orders/create webhook
    await axios.post(`https://${shop}/admin/api/2023-07/webhooks.json`, {
      webhook: {
        topic: 'orders/create',
        address: `${HOST}/webhooks/orders/create`,
        format: 'json'
      }
    }, {
      headers: {
        'X-Shopify-Access-Token': accessToken,
        'Content-Type': 'application/json'
      }
    });

    res.redirect('/dashboard');
  } catch (error) {
    console.error('OAuth or webhook error:', error?.response?.data || error.message);
    res.status(500).send('OAuth or webhook registration failed');
  }
});

app.post('/webhooks/orders/create', async (req, res) => {
  const order = req.body;
  console.log('🔔 New order webhook received:', order);

  if (automationConfig.toggles.highValue && parseFloat(order.total_price) > automationConfig.highValueThreshold) {
    try {
      await resend.emails.send({
        from: process.env.ALERT_EMAIL_FROM || 'alerts@resend.dev',
        to: process.env.ALERT_EMAIL_TO || 'youremail@example.com',
        subject: '🛒 High-Value Order Alert',
        html: `<p>New order received with value: <strong>£${order.total_price}</strong></p>`
      });
      console.log('✅ Email sent via Resend');
    } catch (err) {
      console.error('❌ Email sending failed:', err?.response?.data || err.message);
    }
  }

  res.sendStatus(200);
});

app.get('/dashboard', (req, res) => {
  const html = fs.readFileSync(__dirname + '/dashboard.html', 'utf8');
  res.send(html);
});

app.get('/config', (req, res) => {
  res.json(automationConfig);
});

app.post('/update-rule', (req, res) => {
  if (!req.body) return res.status(400).send('Invalid input');
  const { toggles = {}, values = {} } = req.body;

  Object.entries(toggles).forEach(([key, val]) => {
    if (automationConfig.toggles.hasOwnProperty(key)) {
      automationConfig.toggles[key] = val;
    }
  });

  Object.entries(values).forEach(([key, val]) => {
    if (automationConfig.hasOwnProperty(key)) {
      automationConfig[key] = parseFloat(val);
    }
  });

  saveConfig(automationConfig);
  res.sendStatus(200);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`✅ SmartBot backend running on ${PORT}`));
