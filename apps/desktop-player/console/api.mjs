/**
 * 하이브 앱 API 호출. 의존 없이 node 만으로 돈다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-31
 */
export async function api(method, body) {
  const response = await fetch(`${process.env.HIVE_APP_API.replace(/\/+$/, '')}/v1/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.HIVE_APP_TOKEN}` },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = new Error(`${method} 실패: HTTP ${response.status} ${(await response.text()).trim()}`);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get('retry-after')) || 0;
    throw error;
  }
  return response.json();
}
