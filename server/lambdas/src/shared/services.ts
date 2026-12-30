import { KMSClient, EncryptCommand, DecryptCommand } from '@aws-sdk/client-kms';
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { requireTenantId } from './db/tenant-context';

const kms = new KMSClient({});
const s3 = new S3Client({});
const secrets = new SecretsManagerClient({});
const sqs = new SQSClient({});
const env = (k: string): string => { const v = process.env[k]; if (!v) throw new Error(`Missing environment variable ${k}`); return v; };

                                                                                              
export async function encryptSecret(plain: string): Promise<string> {
  const res = await kms.send(new EncryptCommand({ KeyId: env('CREDENTIALS_KEY_ID'), Plaintext: Buffer.from(plain, 'utf8') }));
  return Buffer.from(res.CiphertextBlob as Uint8Array).toString('base64');
}
export async function decryptSecret(cipher: string): Promise<string> {
  const res = await kms.send(new DecryptCommand({ CiphertextBlob: Buffer.from(cipher, 'base64') }));
  return Buffer.from(res.Plaintext as Uint8Array).toString('utf8');
}

const bucket = () => env('FILES_BUCKET');
export const presignUpload = (key: string, contentType: string, contentLength?: number) =>
  getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket(), Key: key, ContentType: contentType, ...(contentLength ? { ContentLength: contentLength } : {}) }), { expiresIn: 300, signableHeaders: new Set(['content-type']) }); // sign content-type too, so S3 refuses an upload whose type differs from the one declared
export const presignDownload = (key: string, filename: string) =>
  getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket(), Key: key, ResponseContentDisposition: `attachment; filename="${filename.replace(/["\u0000-\u001f\u007f]/g, '')}"` }), { expiresIn: 300 });
export const putObject = (key: string, body: string, contentType = 'text/html; charset=utf-8') =>
  s3.send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType }));
export const deleteObject = (key: string) => s3.send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
export async function getObjectText(key: string): Promise<string> {
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
  return (await res.Body?.transformToString('utf8')) ?? '';
}

export async function oauthClient(provider: 'google' | 'microsoft'): Promise<{ clientId: string; clientSecret: string }> {
  const res = await secrets.send(new GetSecretValueCommand({ SecretId: env(provider === 'google' ? 'GOOGLE_OAUTH_SECRET_ARN' : 'MICROSOFT_OAUTH_SECRET_ARN') }));
  const parsed = JSON.parse(res.SecretString ?? '{}') as { clientId?: string; clientSecret?: string };
  if (!parsed.clientId || !parsed.clientSecret) throw new Error(`The ${provider} OAuth secret is empty. Add clientId and clientSecret in Secrets Manager.`);
  return { clientId: parsed.clientId, clientSecret: parsed.clientSecret };
}
export const enqueueSend = (draftId: string) => sqs.send(new SendMessageCommand({ QueueUrl: env('SEND_QUEUE_URL'), MessageBody: JSON.stringify({ draftId, tenantId: requireTenantId() }) }));
