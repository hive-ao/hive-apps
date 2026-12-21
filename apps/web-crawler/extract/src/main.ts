#!/usr/bin/env node
/**
 * @author Seok Kyun. Choi.
 * @since 2026-12-22
 */
import { runExtractEngineCli } from '@autocast/extract-engine';
import { hiveDriver } from './hive-driver.js';

// 세션 안에서 돌면 그 세션 id가 수집 요청의 호출자 id가 된다.
process.env.AUTOCAST_CALLER_ID ??= process.env.HIVE_SESSION_ID;

runExtractEngineCli(process.argv.slice(2), { driver: hiveDriver }).then((exitCode) => {
  process.exitCode = exitCode;
});
