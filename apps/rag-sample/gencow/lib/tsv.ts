/** gencow/lib/tsv.ts — 조각의 키워드 색인 값. 두 글자 토큰이고 제목에 무게 A를 준다. 수집과 시험이 같은 함수를 쓴다 */
import { sql } from "drizzle-orm";
import { bigramText } from "./pure";

export const tsvSql = (title: string, path: string[], text: string) =>
  sql`setweight(to_tsvector('simple', ${bigramText(title)}), 'A') || to_tsvector('simple', ${bigramText([...path, text].join("\n"))})`;
