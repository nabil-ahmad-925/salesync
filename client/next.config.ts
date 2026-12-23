import path from 'node:path';
import type { NextConfig } from 'next';

const config: NextConfig = {
                                                                                                                                  
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
                                                                                                        
  experimental: { externalDir: true },
  turbopack: { root: path.join(__dirname, '..') },
  typescript: { ignoreBuildErrors: false },
                                                                                                                                                          
  ...(process.env.NODE_ENV === 'development' ? { async redirects() { return ['deals', 'contacts', 'organizations', 'leads', 'canvas'].map((k) => ({ source: `/${k}/:id([^/_][^/]*)/`, destination: `/${k}/_/?id=:id`, permanent: false })); } } : {}),
};
export default config;
