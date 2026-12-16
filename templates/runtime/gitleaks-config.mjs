#!/usr/bin/env node
// Builds the Gitleaks config used by the pipeline: the repo's own .gitleaks.toml (allowlists, custom rules)
// plus one dokstage rule. The default generic rule ignores all-letter secrets and values containing common
// words ("stopwords"), so keys like that slip through; this rule catches long high-entropy credential values.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stateDir } from './state-dir.mjs';

export const RULE_ID = 'dokstage-credential-assignment';

const EXTRA_RULES = `
[[rules]]
id = "${RULE_ID}"
description = "Long high-entropy value assigned to a credential-like name"
regex = '''(?i)(?:api[_-]?key|(?:private|signing|encryption|access|master|app|hmac|jwt)[_-]?key|secret|token|passw(?:or)?d|credential|auth)[\\w.-]*["'\\]]*\\s*(?::=|=>|=|:)\\s*["']?(?:bearer\\s+)?([A-Za-z0-9_+/=-]{64,})["']?'''
secretGroup = 1
entropy = 4.3
keywords = ["key", "secret", "token", "passw", "credential", "auth"]

[[rules.allowlists]]
description = "certificates, hashes, paths and URLs are not credentials"
regexTarget = "line"
regexes = ['''(?i)(?:cert|pem|hash|digest|path|url|uri|public|checksum|integrity)[\\w.-]*["'\\]]*\\s*(?::=|=>|=|:)''']
`;

const HAS_RULE = new RegExp(`^\\s*id\\s*=\\s*(["'])${RULE_ID}\\1`, 'm');
const HAS_EXTEND = /^\s*\[extend\]/m;

export function buildGitleaksConfig(repoConfig) {
  let base = repoConfig ?? '';
  if (HAS_RULE.test(base)) return base;
  if (base && !base.endsWith('\n')) base += '\n';
  // A config without [extend] would replace Gitleaks' default rules; keep them unless the repo chose otherwise.
  if (!HAS_EXTEND.test(base)) base += '[extend]\nuseDefault = true\n';
  return base + EXTRA_RULES;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const repoConfig = existsSync('.gitleaks.toml') ? readFileSync('.gitleaks.toml', 'utf8') : null;
  const dir = stateDir(process.env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'gitleaks.toml'), buildGitleaksConfig(repoConfig));
}
