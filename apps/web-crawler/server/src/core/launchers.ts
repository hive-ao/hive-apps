/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-29
 */
import { PuppeteerBrowserLauncher, type BrowserLauncher, type BrowserOptions, type CrawlerBrowser } from '@autocast/web-crawler';
import type { ProfileCookie } from '../file-download.js';

/**
 * 이 PC의 Chrome을 파이프로 붙여 띄운다.
 * 🔴 파이프로 붙인 Chrome은 코어 프로세스가 강제로 죽어도 따라 끝난다 — 포트(웹소켓)로 붙이면 남아 프로필을 쥔다.
 */
export class PipedLauncher implements BrowserLauncher {
  constructor(private readonly inner: BrowserLauncher = new PuppeteerBrowserLauncher()) {}

  launch(options?: BrowserOptions): Promise<CrawlerBrowser> {
    return this.inner.launch({ ...options, pipe: true } as BrowserOptions);
  }
}

/** 띄운 브라우저를 쥐고 있다가 취소하면 바로 닫는다. 취소 뒤에 뜬 브라우저도 곧바로 닫는다. */
export class CancellableLauncher implements BrowserLauncher {
  private readonly open = new Set<() => Promise<void>>();
  private cancelled = false;

  constructor(private readonly inner: BrowserLauncher) {}

  async launch(options?: BrowserOptions): Promise<CrawlerBrowser> {
    const browser = await this.inner.launch(options);
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      this.open.delete(close);
      return (closing ??= browser.close());
    };
    this.open.add(close);
    if (this.cancelled) {
      await close();
      throw new Error('취소한 작업이다');
    }
    return { newPage: () => browser.newPage(), close, ...(browser.cookies === undefined ? {} : { cookies: () => browser.cookies!() }) };
  }

  async cancel(): Promise<void> {
    this.cancelled = true;
    await Promise.allSettled([...this.open].map((close) => close()));
  }
}

/**
 * 브라우저를 닫기 직전에 그 브라우저가 쥔 쿠키를 모아 두는 launcher다.
 * 🔴 프로필 폴더에서 다시 읽지 않는 이유: 세션 쿠키(만료 없음)는 브라우저를 닫으면 프로필에 남지 않아, 수집 중 받은 로그인으로는 파일을 못 받는다.
 */
export class CookieCapturingLauncher implements BrowserLauncher {
  readonly cookies: ProfileCookie[] = [];

  constructor(private readonly inner: BrowserLauncher = new PuppeteerBrowserLauncher()) {}

  async launch(options?: BrowserOptions): ReturnType<BrowserLauncher['launch']> {
    const browser = await this.inner.launch(options);
    return {
      newPage: () => browser.newPage(),
      close: async () => {
        try {
          this.cookies.push(...((await browser.cookies?.()) ?? []));
        } finally {
          await browser.close();
        }
      },
      ...(browser.cookies === undefined ? {} : { cookies: () => browser.cookies!() }),
    };
  }
}
