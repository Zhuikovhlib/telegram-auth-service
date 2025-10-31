require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { TelegramClient } = require('telegram');
const { StringSession } = require('telegram/sessions');
const input = require('input');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

// Store active sessions temporarily (in production, use Redis or similar)
const activeSessions = new Map();

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Start authentication process
app.post('/auth/start', async (req, res) => {
  try {
    const { apiId, apiHash, phone } = req.body;

    if (!apiId || !apiHash || !phone) {
      return res.status(400).json({ 
        error: 'Missing required fields: apiId, apiHash, phone' 
      });
    }

    console.log(`[AUTH START] Initiating auth for phone: ${phone}`);

    // Create a new StringSession
    const stringSession = new StringSession('');
    
    // Create TelegramClient
    const client = new TelegramClient(
      stringSession,
      parseInt(apiId),
      apiHash,
      {
        connectionRetries: 5,
      }
    );

    // Connect and send code
    await client.connect();
    
    const result = await client.sendCode(
      {
        apiId: parseInt(apiId),
        apiHash: apiHash,
      },
      phone
    );

    const sessionId = `session_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    // Store session data
    activeSessions.set(sessionId, {
      client,
      phone,
      phoneCodeHash: result.phoneCodeHash,
      apiId: parseInt(apiId),
      apiHash,
      createdAt: Date.now(),
    });

    console.log(`[AUTH START] Code sent successfully. Session ID: ${sessionId}`);

    res.json({
      success: true,
      sessionId,
      phoneCodeHash: result.phoneCodeHash,
    });

  } catch (error) {
    console.error('[AUTH START] Error:', error);
    res.status(500).json({ 
      error: 'Failed to start authentication',
      details: error.message 
    });
  }
});

// Verify code
app.post('/auth/verify-code', async (req, res) => {
  try {
    const { sessionId, code } = req.body;

    if (!sessionId || !code) {
      return res.status(400).json({ 
        error: 'Missing required fields: sessionId, code' 
      });
    }

    const sessionData = activeSessions.get(sessionId);
    if (!sessionData) {
      return res.status(404).json({ 
        error: 'Session not found or expired' 
      });
    }

    console.log(`[VERIFY CODE] Verifying code for session: ${sessionId}`);

    const { client, phone, phoneCodeHash } = sessionData;

    try {
      // Sign in with code
      await client.invoke(
        new (require('telegram/tl').Api.auth.SignIn)({
          phoneNumber: phone,
          phoneCodeHash: phoneCodeHash,
          phoneCode: code,
        })
      );

      // Get session string
      const sessionString = client.session.save();

      // Clean up
      await client.disconnect();
      activeSessions.delete(sessionId);

      console.log(`[VERIFY CODE] Authentication successful for session: ${sessionId}`);

      res.json({
        success: true,
        sessionString: sessionString,
      });

    } catch (error) {
      // Check if 2FA is required
      if (error.errorMessage === 'SESSION_PASSWORD_NEEDED' || error.message.includes('password')) {
        console.log(`[VERIFY CODE] 2FA required for session: ${sessionId}`);
        
        res.json({
          success: false,
          needsPassword: true,
          message: 'Two-factor authentication is enabled. Password required.',
        });
      } else {
        throw error;
      }
    }

  } catch (error) {
    console.error('[VERIFY CODE] Error:', error);
    res.status(500).json({ 
      error: 'Failed to verify code',
      details: error.message 
    });
  }
});

// Verify 2FA password
app.post('/auth/verify-password', async (req, res) => {
  try {
    const { sessionId, password } = req.body;

    if (!sessionId || !password) {
      return res.status(400).json({ 
        error: 'Missing required fields: sessionId, password' 
      });
    }

    const sessionData = activeSessions.get(sessionId);
    if (!sessionData) {
      return res.status(404).json({ 
        error: 'Session not found or expired' 
      });
    }

    console.log(`[VERIFY PASSWORD] Verifying 2FA password for session: ${sessionId}`);

    const { client } = sessionData;

    // Sign in with password
    await client.invoke(
      new (require('telegram/tl').Api.auth.CheckPassword)({
        password: await client.computeCheck(password),
      })
    );

    // Get session string
    const sessionString = client.session.save();

    // Clean up
    await client.disconnect();
    activeSessions.delete(sessionId);

    console.log(`[VERIFY PASSWORD] Authentication successful for session: ${sessionId}`);

    res.json({
      success: true,
      sessionString: sessionString,
    });

  } catch (error) {
    console.error('[VERIFY PASSWORD] Error:', error);
    res.status(500).json({ 
      error: 'Failed to verify password',
      details: error.message 
    });
  }
});

// Clean up expired sessions every 5 minutes
setInterval(() => {
  const now = Date.now();
  const timeout = 10 * 60 * 1000; // 10 minutes

  for (const [sessionId, data] of activeSessions.entries()) {
    if (now - data.createdAt > timeout) {
      console.log(`[CLEANUP] Removing expired session: ${sessionId}`);
      data.client.disconnect().catch(() => {});
      activeSessions.delete(sessionId);
    }
  }
}, 5 * 60 * 1000);

app.listen(PORT, () => {
  console.log(`Telegram Auth Service running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
});
// Send message to chat
app.post('/message/send', async (req, res) => {
  try {
    const { sessionString, chatId, message } = req.body;

    if (!sessionString || !chatId || !message) {
      return res.status(400).json({ 
        error: 'Missing required fields: sessionString, chatId, message' 
      });
    }

    console.log(`[SEND MESSAGE] Sending to chat: ${chatId}`);

    // Restore session from string
    const stringSession = new StringSession(sessionString);
    
    // Get API credentials from session (you'll need to store these)
    // For now, using env variables as fallback
    const apiId = parseInt(process.env.TELEGRAM_API_ID || '0');
    const apiHash = process.env.TELEGRAM_API_HASH || '';

    const client = new TelegramClient(stringSession, apiId, apiHash, {
      connectionRetries: 5,
    });

    await client.connect();

    // Send message
    await client.sendMessage(chatId, { message: message });

    await client.disconnect();

    console.log(`[SEND MESSAGE] Message sent successfully to ${chatId}`);

    res.json({
      success: true,
      message: 'Message sent successfully'
    });

  } catch (error) {
    console.error('[SEND MESSAGE] Error:', error);
    res.status(500).json({ 
      error: 'Failed to send message',
      details: error.message 
    });
  }
});
