import { getEvents, getCentres, getSpots, parseSpotItems } from './anc.mjs';
import { geocode } from './geocode.mjs';
import { createWatch, listWatches, deleteWatch, runWatch } from './watch.mjs';
import { signUp, logIn, currentUser, updateProfile, sessionFrom, cleanWebhook } from './auth.mjs';
import { sendNotification } from './notify.mjs';

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
};

const reply = (status, body) => ({ status, body });

function requireSession(headers, message) {
  const session = sessionFrom({ headers });
  return session ? { session } : { error: reply(401, { error: message }) };
}

// Shared API dispatcher used by both the self-hosted Node server (`server.mjs`)
// and AWS Lambda (`index.mjs`). Returns `{ status, body }` for matched routes,
// or `null` when unmatched so `server.mjs` can fall through to static assets.
export async function handleApiRequest({
  method,
  path,
  query = {},
  headers = {},
  body = {},
  watchContext = {},
  allowDevRoutes = false,
}) {
  if (method === 'OPTIONS') return { status: 204 };

  const pathname = String(path || '');

  if (method === 'GET' && pathname.endsWith('/health')) {
    return reply(200, { ok: true });
  }

  if (method === 'GET' && pathname.endsWith('/events')) {
    try {
      const [centres, events] = await Promise.all([getCentres(), getEvents()]);
      return reply(200, { centres, events });
    } catch (e) {
      console.error(e);
      return reply(502, { error: 'Upstream community centre API unavailable' });
    }
  }

  if (method === 'GET' && pathname.endsWith('/spots')) {
    try {
      const spots = await getSpots(parseSpotItems(query.items));
      return reply(200, { spots });
    } catch (e) {
      console.error(e);
      return reply(502, { error: 'Upstream community centre API unavailable' });
    }
  }

  if (method === 'GET' && pathname.endsWith('/geocode')) {
    try {
      const result = await geocode(query.q);
      return result ? reply(200, result) : reply(404, { error: 'Location not found' });
    } catch (e) {
      console.error(e);
      return reply(502, { error: 'Geocoding unavailable' });
    }
  }

  // --- accounts ---

  if (method === 'POST' && pathname.endsWith('/auth/signup')) {
    try {
      return reply(201, await signUp(body));
    } catch (e) {
      return reply(400, { error: e.message || 'Could not create account' });
    }
  }

  if (method === 'POST' && pathname.endsWith('/auth/login')) {
    try {
      return reply(200, await logIn(body));
    } catch (e) {
      return reply(401, { error: e.message || 'Could not sign in' });
    }
  }

  if (method === 'GET' && pathname.endsWith('/auth/me')) {
    try {
      const user = await currentUser(sessionFrom({ headers }));
      return user ? reply(200, { user }) : reply(401, { error: 'Not signed in' });
    } catch (e) {
      console.error(e);
      return reply(500, { error: 'Could not load account' });
    }
  }

  if (method === 'PUT' && pathname.endsWith('/profile')) {
    const { session, error } = requireSession(headers, 'Not signed in');
    if (error) return error;
    try {
      return reply(200, { user: await updateProfile(session, body) });
    } catch (e) {
      console.error(e);
      return reply(400, { error: e.message || 'Could not update profile' });
    }
  }

  if (method === 'POST' && pathname.endsWith('/notify/test')) {
    const { error } = requireSession(headers, 'Sign in to test notifications');
    if (error) return error;
    try {
      const config = cleanWebhook(body);
      if (!config) return reply(400, { error: 'Enter a valid webhook URL (https://…)' });
      await sendNotification({
        title: 'Easy Drop-In',
        text: 'Test notification — your webhook is working!',
        config,
      });
      return reply(200, { sent: true });
    } catch (e) {
      console.error(e);
      return reply(400, { error: e.message || 'Test notification failed' });
    }
  }

  // --- registration alerts ---

  if (method === 'POST' && pathname.endsWith('/watch')) {
    const { session, error } = requireSession(headers, 'Sign in to create alerts');
    if (error) return error;
    try {
      return reply(201, await createWatch(body, { ...watchContext, email: session.email }));
    } catch (e) {
      console.error(e);
      return reply(400, { error: e.message || 'Could not create watch' });
    }
  }

  if (method === 'GET' && pathname.endsWith('/watch')) {
    const { session, error } = requireSession(headers, 'Sign in to view alerts');
    if (error) return error;
    try {
      return reply(200, { watches: await listWatches(session.email) });
    } catch (e) {
      console.error(e);
      return reply(502, { error: 'Could not list watches' });
    }
  }

  if (allowDevRoutes && method === 'POST' && pathname.endsWith('/watch/run')) {
    try {
      return reply(200, await runWatch(body));
    } catch (e) {
      console.error(e);
      return reply(502, { error: e.message || 'Watch run failed' });
    }
  }

  const deleteMatch = method === 'DELETE' && /\/watch\/([^/]+)$/.exec(pathname);
  if (deleteMatch) {
    const { session, error } = requireSession(headers, 'Sign in to manage alerts');
    if (error) return error;
    try {
      const watchId = decodeURIComponent(deleteMatch[1]);
      return reply(200, await deleteWatch(watchId, session.email));
    } catch (e) {
      if (e instanceof URIError) return reply(400, { error: 'Invalid watch id' });
      console.error(e);
      return reply(502, { error: 'Could not delete watch' });
    }
  }

  return null;
}
