import { MetadataRoute } from 'next';

// output: 'export'(정적 내보내기)에서는 빌드 때 한 번 만들어 파일로 둔다
export const dynamic = 'force-static';

const BASE_URL =
  process.env.NEXT_PUBLIC_SITE_URL || 'https://status.advenoh.pe.kr';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: '/api/',
    },
    sitemap: `${BASE_URL}/sitemap.xml`,
  };
}
