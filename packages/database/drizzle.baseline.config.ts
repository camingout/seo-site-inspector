import { config } from 'dotenv';
import { resolve } from 'node:path';
import { defineConfig } from 'drizzle-kit';

config({ path: resolve(process.cwd(), '../../.env.local') });

/**
 * Generates an ephemeral baseline fixture for CI from the schema that already
 * exists in Neon. Pro-only tables are deliberately excluded; they are applied
 * by the checked-in additive migration in ./drizzle.
 */
export default defineConfig({
  schema: ['./src/schema.ts'],
  out: './drizzle-baseline',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
  strict: true,
  verbose: true,
});
