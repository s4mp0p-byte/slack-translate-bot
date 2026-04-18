import { App, ExpressReceiver, Assistant } from '@slack/bolt';
import OpenAI from 'openai';

const {
  SLACK_SIGNING_SECRET,
  SLACK_BOT_TOKEN,
  OPENAI_API_KEY,
  OPENAI_MODEL = 'gpt-4.1-mini',
  PORT = '3000',
} = process.env;

if (!SLACK_SIGNING_SECRET || !SLACK_BOT_TOKEN || !OPENAI_API_KEY) {
  throw new Error(
    'Missing required env vars: SLACK_SIGNING_SECRET, SLACK_BOT_TOKEN, OPENAI_API_KEY'
  );
}

const receiver = new ExpressReceiver({
  signingSecret: SLACK_SIGNING_SECRET,
  endpoints: '/slack/events',
  processBeforeResponse: true,
});

const app = new App({
  token: SLACK_BOT_TOKEN,
  receiver,
});

const openai = new OpenAI({
  apiKey: OPENAI_API_KEY,
});

async function askModel({ prompt, system }) {
  const response = await openai.responses.create({
    model: OPENAI_MODEL,
    instructions: system,
    input: prompt,
  });

  return (response.output_text || '').trim();
}

function formatContext(context) {
  if (!context) return 'No additional Slack context available.';
  try {
    return JSON.stringify(context, null, 2);
  } catch {
    return String(context);
  }
}

const assistant = new Assistant({
  threadStarted: async ({ say, setSuggestedPrompts, saveThreadContext }) => {
    await saveThreadContext({ startedAt: new Date().toISOString() });

    await setSuggestedPrompts({
      prompts: [
        {
          title: 'Tiivistä keskustelu',
          message: 'Tiivistä tämä keskustelu lyhyesti suomeksi.',
        },
        {
          title: 'Kirjoita vastaus',
          message: 'Kirjoita ystävällinen vastaus tähän keskusteluun.',
        },
        {
          title: 'Listaa toimenpiteet',
          message: 'Listaa keskustelun tärkeimmät toimenpiteet.',
        },
      ],
    });

    await say({
      text: 'Nano nano! Olen Mork. Kysy mitä vain, niin vastaan parhaani mukaan.',
    });
  },

  threadContextChanged: async ({ logger, payload }) => {
    logger.info('assistant_thread_context_changed');
    logger.info(JSON.stringify(payload));
  },

  userMessage: async ({
    logger,
    client,
    say,
    getThreadContext,
    setTitle,
    payload,
    context,
  }) => {
    try {
      const userText = payload.text || '';
      const threadContext = await getThreadContext();

      const system = [
        'You are Mork, a helpful Slack AI assistant.',
        'Reply in Finnish unless the user clearly asks for another language.',
        'Be concise, practical, and honest about uncertainty.',
        'If asked to summarize, produce a clear summary with bullet points only when useful.',
      ].join(' ');

      const prompt = [
        `User message:\n${userText}`,
        '',
        `Assistant thread context:\n${formatContext(threadContext)}`,
        '',
        `Slack context:\n${formatContext(context)}`,
      ].join('\n');

      const answer = await askModel({ prompt, system });

      const title = userText.length > 60 ? `${userText.slice(0, 57)}...` : userText;
      if (title) {
        await setTitle(title);
      }

      await say({
        text: answer || 'En saanut muodostettua vastausta.',
      });
    } catch (error) {
      logger.error(error);

      await client.chat.postMessage({
        channel: payload.channel_id,
        thread_ts: payload.thread_ts,
        text: 'Vastaaminen epäonnistui.',
      });
    }
  },
});

app.assistant(assistant);

// App mention toimii edelleen kanavissa
app.event('app_mention', async ({ event, say, logger }) => {
  try {
    const prompt = String(event.text || '').replace(/<@[^>]+>/g, '').trim();

    if (!prompt) {
      await say({
        thread_ts: event.ts,
        text: 'Nano nano! Kysy mitä vain, niin vastaan parhaani mukaan.',
      });
      return;
    }

    const answer = await askModel({
      prompt,
      system:
        'You are Mork, a helpful Slack bot. Reply in Finnish, clearly and concisely. If uncertain, say so.',
    });

    await say({
      thread_ts: event.ts,
      text: answer || 'En saanut muodostettua vastausta.',
    });
  } catch (error) {
    logger.error(error);
    await say({
      thread_ts: event.ts,
      text: 'Vastaaminen epäonnistui.',
    });
  }
});

// DM:t bottiin
app.event('message', async ({ event, client, logger }) => {
  try {
    if (event.subtype || event.bot_id) return;
    if (event.channel_type !== 'im') return;
    if (!event.text?.trim()) return;

    const answer = await askModel({
      prompt: event.text,
      system:
        'You are Mork, a helpful Slack bot. Reply in Finnish, clearly and concisely. If uncertain, say so.',
    });

    await client.chat.postMessage({
      channel: event.channel,
      thread_ts: event.thread_ts || event.ts,
      text: answer || 'En saanut muodostettua vastausta.',
    });
  } catch (error) {
    logger.error(error);
  }
});

receiver.router.get('/healthz', (_req, res) => {
  res.status(200).send('ok');
});

(async () => {
  await app.start(Number(PORT));
  console.log(`⚡️ Mork AI Assistant is running on port ${PORT}`);
})();