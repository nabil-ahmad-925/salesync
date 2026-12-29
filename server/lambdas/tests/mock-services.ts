const decode = (s: string): string => {
  if (s.startsWith('encrypted:')) return s.slice('encrypted:'.length);
  if (s.startsWith('enc:')) return Buffer.from(s.slice('enc:'.length), 'base64').toString();
  return s;
};

export const makeServicesMock = (overrides: Record<string, unknown> = {}) => ({
  encryptSecret: async (s: string) => `encrypted:${s}`,
  decryptSecret: async (s: string) => decode(s),
  presignUpload: async () => 'https://s3.test/upload', presignDownload: async () => 'https://s3.test/download',
  putObject: async () => undefined, deleteObject: async () => undefined, getObjectText: async () => '', enqueueSend: async () => undefined,
  oauthClient: async () => ({ clientId: 'x', clientSecret: 'y' }),
  ...overrides,
});
