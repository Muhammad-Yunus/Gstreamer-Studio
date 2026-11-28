import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

const dbHost = process.env.DB_HOST || 'localhost';
const useSsl = process.env.DB_SSL === 'true' || dbHost.includes('supabase.com');

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['gstremer_studio'],
  dbCredentials: {
    host: dbHost,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME || 'postgres',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || '',
    ssl: useSsl ? { rejectUnauthorized: false } : false,
  },
});
