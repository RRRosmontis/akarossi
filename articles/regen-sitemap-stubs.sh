#!/bin/bash
# regen-sitemap-stubs.sh — akaros.si SEO 每日再生（保留脚本名兼容旧调用；现在只生成 sitemap.xml，不再生成 stub 目录）
#
# 数据源：CDN https://cdn.rrrosmontis.icu/articles/（index.json 清单 + <id>/content.html 正文）
# 产出：sitemap.xml（文章 URL 采用干净短链 https://akaros.si/articles/<id>）
# 说明：/articles/<id> 由服务端 URL 覆写（Nginx rewrite / Pages _redirects）透明交给 /articles/index.html 渲染，
#       已不需要 /articles/<id>/index.html 跳转 stub；如需输出目录可用环境变量 SITE_DIR 指定。
export LC_ALL=C.UTF-8
set -u

W="${SITE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
A="$W/articles"
C=https://cdn.rrrosmontis.icu/articles
SITE=https://akaros.si
T=$(mktemp)
trap 'rm -f "$T"' EXIT

E=$(grep -oE '"[0-9]{5}"' "$A/excluded.json" 2>/dev/null | tr -d '"' || true)

STATIC_PAGES='|2026-10-26|weekly|1.0
/articles/|2026-10-16|weekly|0.8
/notes/|2026-10-12|weekly|0.5
/programs/tools/markdown|2026-06-11|monthly|0.4
/programs/games/2048|2026-06-11|monthly|0.4
/programs/games/minesweeper|2026-06-11|monthly|0.4
/programs/games/thunder-fighter|2026-10-16|monthly|0.4
/programs/games/xterfusion|2026-06-11|monthly|0.4'

em() { echo " <url>"; echo "  <loc>$1</loc>"; if [ -n "$2" ]; then echo "  <lastmod>$2</lastmod>"; fi; echo "  <changefreq>$3</changefreq>"; echo "  <priority>$4</priority>"; echo " </url>"; }

IDS=$(curl -s --max-time 20 "$C/index.json" | grep -oE '"name":[[:space:]]*"[0-9]{5}"' | grep -oE '[0-9]{5}' | sort)

{
echo '<?xml version="1.0" encoding="UTF-8"?>'
echo '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
em "$SITE/" 2026-10-26 weekly 1.0
em "$SITE/articles/" 2026-10-16 weekly 0.8

for id in $IDS; do
  if echo "$E" | grep -qx "$id"; then continue; fi
  html=$(curl -s --max-time 20 "$C/$id/content.html")
  flat=$(printf '%s' "$html" | tr '\n' ' ')
  raw=$(printf '%s' "$flat" | grep -oE 'content-info-text.{0,400}' | grep -oE '[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}' | head -1)
  dt=""
  if [ -n "$raw" ]; then
    y=${raw%%-*}; rest=${raw#*-}; m=${rest%%-*}; d=${rest#*-}; m=$((10#$m)); d=$((10#$d));
    if [ ${#m} -eq 1 ]; then m=0$m; fi; if [ ${#d} -eq 1 ]; then d=0$d; fi; dt="$y-$m-$d";
  fi
  em "$SITE/articles/$id" "$dt" monthly 0.6
done

printf '%s\n' "$STATIC_PAGES" | tail -n +3 | while IFS='|' read -r path lastmod changefreq priority; do
  em "$SITE$path" "$lastmod" "$changefreq" "$priority"
done
echo "</urlset>"
} > "$T"

if grep -q "</urlset>" "$T" && [ "$(grep -c "<url>" "$T")" -ge 10 ]; then
  cat "$T" > "$W/sitemap.xml"
  echo "$(date) OK: sitemap only ($(grep -c "<url>" "$W/sitemap.xml") urls, clean /articles/<id> URLs, no stubs)"
else
  echo "$(date) FAILED: kept old sitemap"
  exit 1
fi
