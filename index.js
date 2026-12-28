import { createSettings } from '../settings.js';
import { createAudit } from './audit.js';
import { createModeration } from './moderation.js';
import { createManage } from './manage.js';
import { createRatings } from './ratings.js';
import { createTickets } from './tickets.js';
import { createApplications } from './applications.js';
import { createSuggestions } from './suggestions.js';
import { createLevels } from './levels.js';
import { createProtection } from './protection.js';
import { createCommunity } from './community.js';

/** The bot and the website both call these, so permission checks live in exactly one place. */
export function createServices({ db, client, config }) {
  const s = { db, client, config };
  s.settings = createSettings(db);
  s.audit = createAudit(s);
  s.moderation = createModeration(s);
  s.manage = createManage(s);
  s.ratings = createRatings(s);
  s.tickets = createTickets(s);
  s.applications = createApplications(s);
  s.suggestions = createSuggestions(s);
  s.levels = createLevels(s);
  s.protection = createProtection(s);
  s.community = createCommunity(s);
  return s;
}
