                                                                                               
process.env.DYNAMODB_ENDPOINT ??= 'http://localhost:8000';
import { existsSync } from 'node:fs';
if (existsSync('.env')) process.loadEnvFile('.env');           // server/lambdas/.env, see .env.example
if (!process.env.AWS_REGION) throw new Error('AWS_REGION is not set. Copy .env.example to .env in server/lambdas.');
process.env.AWS_ACCESS_KEY_ID = 'local';
process.env.AWS_SECRET_ACCESS_KEY = 'local';
process.env.FILES_BUCKET = 'test-bucket';
process.env.CREDENTIALS_KEY_ID = 'test-key';
