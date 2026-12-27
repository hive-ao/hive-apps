/**
 * 판 저장 — `<root>/<곡 id>/<판 번호>.json`. 한 번 쓴 판은 고치지 않는다.
 * 파일 일을 모두 동기로 해서, 한 프로세스 안에서는 판 확인과 쓰기 사이에 다른 호출이 끼지 않는다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BadInput, NotFound, StaleVersion } from "./errors.js";
import { songSeconds, type Song, type SongContent } from "./song.js";

export interface SongSummary {
  id: string;
  title: string;
  version: number;
  bpm: number;
  meter: [number, number];
  key: Song["key"];
  seconds: number;
  updated_at: string;
}

export interface VersionInfo {
  version: number;
  title: string;
  /** 그 판에서 한 일. */
  change: string;
  saved_at: string;
}

export interface SongChange {
  song_id: string;
  version: number;
  deleted?: boolean;
}

type Stored = Song & { change: string };

export class SongStore {
  private readonly listeners = new Set<(change: SongChange) => void>();

  constructor(private readonly root: string) {}

  /** 곡이 바뀔 때마다 부른다. 돌려주는 함수로 그만 듣는다. */
  onChange(listener: (change: SongChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(): SongSummary[] {
    let ids: string[];
    try {
      ids = readdirSync(this.root);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    return ids
      .flatMap((id) => {
        const versions = this.numbers(id);
        if (!versions.length) return [];
        const version = versions.at(-1)!;
        const song = this.load(id, version);
        const { title, bpm, meter, key } = song;
        return [{ id, title, version, bpm, meter, key, seconds: Math.round(songSeconds(song)), updated_at: this.savedAt(id, version) }];
      })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  read(id: string, version?: number): Song {
    const versions = this.existing(id);
    const wanted = version ?? versions.at(-1)!;
    if (!versions.includes(wanted)) throw new NotFound(`곡 ${id}에 ${wanted}판이 없다 — 있는 판은 1~${versions.at(-1)}`);
    const { change: _, ...song } = this.load(id, wanted);
    return song;
  }

  versions(id: string): VersionInfo[] {
    return this.existing(id).map((version) => {
      const { title, change } = this.load(id, version);
      return { version, title, change, saved_at: this.savedAt(id, version) };
    });
  }

  create(content: SongContent, change = "새 곡"): Song {
    const id = randomUUID().slice(0, 8);
    mkdirSync(this.dir(id), { recursive: true });
    return this.save(id, 1, content, change);
  }

  /** base는 고치기 전에 읽은 판. 지금 판이 아니면 아무것도 쓰지 않는다. */
  update(id: string, base: unknown, change: string, edit: (song: Song) => SongContent): Song {
    const current = this.read(id);
    if (!Number.isInteger(base)) throw new BadInput(`base_version이 있어야 한다 — 지금 판은 ${current.version}이다`);
    if (base !== current.version) throw new StaleVersion(base as number, current.version);
    return this.save(id, current.version + 1, edit(current), change);
  }

  /** 옛 판의 내용으로 새 판을 만든다. */
  revert(id: string, base: unknown, version: unknown): Song {
    if (!Number.isInteger(version)) throw new BadInput("version: 되돌아갈 판 번호가 있어야 한다");
    const old = this.read(id, version as number);
    return this.update(id, base, `${old.version}판으로 되돌림`, () => old);
  }

  remove(id: string): void {
    this.existing(id);
    rmSync(this.dir(id), { recursive: true });
    this.emit({ song_id: id, version: 0, deleted: true });
  }

  private save(id: string, version: number, content: SongContent, change: string): Song {
    const { title, bpm, meter, key, lyrics, tracks, sections } = content;
    const song: Song = { id, version, title, bpm, meter, key, ...(lyrics === undefined ? {} : { lyrics }), tracks, sections };
    const tmp = join(this.dir(id), `.${randomUUID()}.tmp`);
    writeFileSync(tmp, JSON.stringify({ ...song, change } satisfies Stored));
    renameSync(tmp, this.file(id, version));
    this.emit({ song_id: id, version });
    return song;
  }

  private emit(change: SongChange): void {
    for (const listener of this.listeners) listener(change);
  }

  private dir(id: string): string {
    // id가 경로가 되므로 만든 꼴만 받는다.
    if (!/^[0-9a-f]{8}$/.test(id)) throw new NotFound(`없는 곡이다: ${id}`);
    return join(this.root, id);
  }

  private file(id: string, version: number): string {
    return join(this.dir(id), `${version}.json`);
  }

  private numbers(id: string): number[] {
    try {
      return readdirSync(this.dir(id))
        .flatMap((f) => (/^[1-9]\d*\.json$/.test(f) ? [Number.parseInt(f, 10)] : []))
        .sort((a, b) => a - b);
    } catch (e) {
      if (e instanceof NotFound || ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return [];
      throw e;
    }
  }

  private existing(id: string): number[] {
    const versions = this.numbers(id);
    if (!versions.length) throw new NotFound(`없는 곡이다: ${id}`);
    return versions;
  }

  private load(id: string, version: number): Stored {
    return JSON.parse(readFileSync(this.file(id, version), "utf8")) as Stored;
  }

  private savedAt(id: string, version: number): string {
    return statSync(this.file(id, version)).mtime.toISOString();
  }
}
