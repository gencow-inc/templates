/** 화면에 보이는 주소: %EC…로 인코딩된 한글 경로를 풀어서 보인다. 링크(href)는 원래 주소 그대로 쓴다 */
export function readableUrl(url: string): string {
  try { return decodeURI(url); } catch { return url; }
}
