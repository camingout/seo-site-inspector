import { neon } from '@neondatabase/serverless';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from './schema';
import * as proRouteSchema from './pro-route-schema';

export function createDatabase(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is required to connect to the database.');
  const client = neon(connectionString);
  return drizzle({ client, schema: { ...schema, ...proRouteSchema } });
}

/** Transaction-capable PostgreSQL connection for durable worker operations. */
export function createPostgresClient(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error('DATABASE_URL is required to connect to PostgreSQL.');
  return postgres(connectionString, { max: 10, idle_timeout: 20, connect_timeout: 10 });
}
