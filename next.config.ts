import type { NextConfig } from 'next';

// 정적 내보내기(out/). Cloudflare Workers 정적 자산으로 배포한다.
// 화면은 모두 브라우저에서 Supabase 를 읽으므로 서버가 필요 없다.
// 보안 헤더는 정적 내보내기에서 headers() 가 적용되지 않아 public/_headers 로 옮겼다.
const nextConfig: NextConfig = {
  output: 'export',
  trailingSlash: true,
};

export default nextConfig;
