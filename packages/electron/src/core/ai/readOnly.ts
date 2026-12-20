/**
 * Whether a proposed command only reads — strictly enough to run it without a click
 * (`autoApprove`, docs/concepts/ai-integration.md). An allowlist, not a blocklist: every
 * part of a pipe or chain has to be a known reader with arguments that keep it one,
 * nothing may write a file through a redirect, and nothing may run other code through
 * `$(…)`, backticks, `-exec`, a script or a subshell. Anything this can't read with
 * certainty — in bash, PowerShell or cmd alike — counts as not read-only and waits for
 * a click, as before. `risk.ts` rates commands for the card; this only decides which may
 * skip the click.
 */

type Check = (args: string[]) => boolean;

const positional = (args: string[]): string[] => args.filter((a) => !a.startsWith('-'));
const any: Check = () => true;
const noArgs: Check = (args) => args.length === 0;
const flagsOnly: Check = (args) => positional(args).length === 0;
const without =
  (re: RegExp): Check =>
  (args) =>
    !args.some((a) => re.test(a));
const firstIs =
  (re: RegExp): Check =>
  (args) => {
    const p = positional(args)[0];
    return p !== undefined && re.test(p);
  };
const exactly =
  (re: RegExp): Check =>
  (args) =>
    args.length === 1 && re.test(args[0]);
const all =
  (...checks: Check[]): Check =>
  (args) =>
    checks.every((c) => c(args));
const atMost =
  (n: number): Check =>
  (args) =>
    positional(args).length <= n;

/** A flag that makes a program write its output to a file. */
const OUTPUT_FILE = /^(-o|--output(=.*)?|-o.+)$/;

/** Per program: whether these arguments keep it a reader. Names are lower-cased, so
 *  PowerShell's cmdlets match however they are written. */
const PROGRAMS: Record<string, Check> = {
  // files and text
  ls: any,
  ll: any,
  dir: any,
  cat: any,
  tac: any,
  head: any,
  tail: without(/^(-[a-zA-Z0-9]*[fF][a-zA-Z0-9]*|--follow.*|--retry|--pid.*)$/),
  grep: any,
  egrep: any,
  fgrep: any,
  zgrep: any,
  zcat: any,
  rg: without(/^(--pre(=.*)?|--pre-glob.*)$/),
  find: without(/^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/),
  locate: any,
  tree: without(OUTPUT_FILE),
  stat: any,
  file: without(/^(-C|--compile)$/),
  wc: any,
  sort: without(/^(-o.*|--output.*)$/),
  uniq: atMost(1),
  cut: any,
  tr: any,
  column: any,
  nl: any,
  rev: any,
  diff: any,
  cmp: any,
  md5sum: any,
  sha1sum: any,
  sha256sum: any,
  basename: any,
  dirname: any,
  realpath: any,
  readlink: any,
  jq: any,
  yq: without(/^(-i|--inplace)$/),
  echo: any,
  printf: any,
  true: noArgs,
  test: any,
  pwd: any,
  which: any,
  whereis: any,
  type: any,
  // awk and sed can write files and run programs from their script: only when the
  // script shows none of that.
  awk: (args) => !/\bsystem\s*\(|\|\s*"|\bgetline\b|>|\bfflush\b/.test(args.join(' ')) && !args.some((a) => /^(-f|--file|-i|--include|-E|--exec)/.test(a)),
  gawk: (args) => PROGRAMS.awk(args),
  mawk: (args) => PROGRAMS.awk(args),
  sed: (args) =>
    !args.some((a) => /^(-i.*|--in-place.*|-[a-zA-Z]*i[a-zA-Z]*|-f|--file.*|-s|--separate)$/.test(a)) &&
    sedScripts(args).every((script) => !/(^|[^A-Za-z])[we]([\s;}]|$)|\/[gpIiM0-9]*[we]([\s;}]|$)/.test(script)),

  // the system
  df: any,
  du: any,
  free: any,
  uptime: any,
  ps: any,
  pgrep: any,
  pstree: any,
  uname: any,
  hostname: flagsOnly,
  hostnamectl: (args) => positional(args).length === 0 || firstIs(/^status$/)(args),
  timedatectl: (args) => positional(args).length === 0 || firstIs(/^(status|show|list-timezones|timesync-status)$/)(args),
  whoami: any,
  id: any,
  groups: any,
  who: any,
  w: any,
  last: any,
  lastlog: any,
  date: (args) => positional(args).every((a) => a.startsWith('+')) && without(/^(-s|--set.*)$/)(args),
  lsblk: any,
  blkid: any,
  findmnt: any,
  lscpu: any,
  lsmem: any,
  lspci: any,
  lsusb: any,
  lsof: any,
  vmstat: any,
  iostat: any,
  mpstat: any,
  nproc: any,
  dmesg: without(/^(-c|-C|--clear|--read-clear|-w|--follow|-W|--follow-new|-n|--console-level.*|-D|-E|--console-off|--console-on)$/),
  top: (args) => args.some((a) => /^-[a-zA-Z]*b/.test(a)) && args.some((a) => /^-[a-zA-Z]*n/.test(a)),
  sysctl: without(/^(-w|--write|-p.*|--load.*|--system|.*=.*)$/),
  getent: any,
  mount: noArgs,
  systemctl: firstIs(/^(status|show|cat|list-units|list-unit-files|list-timers|list-sockets|list-dependencies|is-active|is-enabled|is-failed)$/),
  service: (args) => (args.length === 1 && args[0] === '--status-all') || (args.length === 2 && args[1] === 'status'),
  journalctl: without(/^(-[a-zA-Z]*f[a-zA-Z]*|--follow|--vacuum.*|--rotate|--flush|--sync|--relinquish-var|--setup-keys|--update-catalog|--new-id128)$/),
  loginctl: firstIs(/^(list-sessions|list-users|list-seats|show-session|show-user|session-status|user-status)$/),
  crontab: exactly(/^-l$/),

  // network
  ss: without(/^(-K|--kill)$/),
  netstat: any,
  ip: (args) => {
    const [first] = args.filter((a) => !/^-(br|brief|c|color|4|6|s|stats|d|details|j|json|p|pretty|o|oneline)$/.test(a));
    if (first === undefined) return false;
    if (!/^(a|addr|address|r|route|l|link|n|neigh|neighbour|rule|maddr|monitor)$/.test(first)) return false;
    const rest = args.slice(args.indexOf(first) + 1);
    return first !== 'monitor' && (rest.length === 0 || /^(show|list|ls|get)$/.test(rest[0]));
  },
  route: flagsOnly,
  arp: (args) => args.every((a) => /^-[an]+$/.test(a)),
  ping: (args) => args.some((a) => /^-[a-zA-Z]*c\d*$/.test(a)),
  traceroute: any,
  tracepath: any,
  dig: any,
  nslookup: (args) => positional(args).length >= 1,
  host: any,
  resolvectl: (args) => positional(args).length === 0 || firstIs(/^(status|query|statistics)$/)(args),
  iptables: (args) => args.length > 0 && args.every((a) => /^(-L|-S|--list|--list-rules|-n|-v|-x|--line-numbers|-[nvxL]+|-t|nat|filter|mangle|raw|INPUT|OUTPUT|FORWARD|PREROUTING|POSTROUTING)$/.test(a)) && args.some((a) => /^(-[nvx]*[LS][nvx]*|--list.*)$/.test(a)),
  nft: firstIs(/^list$/),
  ufw: exactly(/^status$/),

  // services and configs
  nginx: (args) => args.some((a) => /^-[tTvV]$/.test(a)) && without(/^-s$/)(args),
  apachectl: (args) => args.length > 0 && args.every((a) => /^(-t|-S|-M|-v|-V|-D|DUMP_\w+|configtest)$/.test(a)),
  apache2ctl: (args) => PROGRAMS.apachectl(args),
  sshd: (args) => args.some((a) => /^-[tT]$/.test(a)),
  openssl: firstIs(/^(x509|version|verify|crl|asn1parse|ciphers)$/),
  certbot: exactly(/^certificates$/),

  // packages
  dpkg: (args) => args.length > 0 && /^(-l|-L|-s|-S|--list|--listfiles|--status|--search|--get-selections|--print-architecture)$/.test(args[0]),
  'dpkg-query': any,
  rpm: (args) => args.length > 0 && /^(-q[a-zA-Z]*|--query)$/.test(args[0]),
  apt: firstIs(/^(list|show|policy|search)$/),
  'apt-cache': firstIs(/^(policy|show|search|depends|rdepends|madison|showpkg|stats)$/),
  yum: firstIs(/^(list|info|search|history|check-update)$/),
  dnf: firstIs(/^(list|info|search|history|check-update)$/),
  brew: firstIs(/^(list|ls|info|search|outdated|config|doctor|--version)$/),
  snap: firstIs(/^(list|info|version|services|changes)$/),
  npm: firstIs(/^(ls|list|view|outdated)$/),
  pip: firstIs(/^(list|show|freeze)$/),
  pip3: firstIs(/^(list|show|freeze)$/),
  node: exactly(/^(-v|--version)$/),
  python: exactly(/^(-V|--version)$/),
  python3: exactly(/^(-V|--version)$/),
  php: exactly(/^(-v|--version|-m)$/),
  java: exactly(/^(-version|--version)$/),
  ruby: exactly(/^(-v|--version)$/),
  perl: exactly(/^(-v|--version)$/),
  go: exactly(/^version$/),

  // containers and repositories
  docker: (args) => dockerReads(args),
  podman: (args) => dockerReads(args),
  'docker-compose': all(firstIs(/^(ps|logs|config|images|top|version)$/), without(/^(-f|--follow)$/)),
  kubectl: all(firstIs(/^(get|describe|logs|top|version|explain|api-resources|cluster-info)$/), without(/^(-f|--follow|-w|--watch.*)$/)),
  git: (args) => gitReads(args),

  // PowerShell
  'get-childitem': any,
  gci: any,
  'get-content': without(/^-(wait|tail)$/i),
  gc: without(/^-(wait)$/i),
  'get-item': any,
  gi: any,
  'get-itemproperty': any,
  'get-process': any,
  gps: any,
  'get-service': any,
  gsv: any,
  'get-eventlog': any,
  'get-winevent': any,
  'get-netipaddress': any,
  'get-netadapter': any,
  'get-nettcpconnection': any,
  'get-volume': any,
  'get-disk': any,
  'get-psdrive': any,
  'get-computerinfo': any,
  'get-command': any,
  'get-date': any,
  'get-location': any,
  'get-acl': any,
  'get-filehash': any,
  'test-path': any,
  'test-connection': any,
  'test-netconnection': any,
  'resolve-dnsname': any,
  'select-object': any,
  select: any,
  'sort-object': any,
  'measure-object': any,
  'format-table': any,
  ft: any,
  'format-list': any,
  fl: any,
  'out-string': any,
  'select-string': any,
  sls: any,
  'group-object': any,

  // cmd.exe
  ipconfig: (args) => args.every((a) => /^\/all$/i.test(a)),
  systeminfo: noArgs,
  tasklist: any,
  ver: noArgs,
  where: any
};

/** sed's scripts: the values of `-e`, or else its first plain argument. */
function sedScripts(args: string[]): string[] {
  const scripts: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-e' || args[i] === '--expression') scripts.push(args[++i] ?? '');
    else if (args[i].startsWith('--expression=')) scripts.push(args[i].slice('--expression='.length));
    else if (/^-[a-zA-Z]*e./.test(args[i])) return ['w'];
  }
  if (scripts.length) return scripts;
  const first = positional(args)[0];
  return first === undefined ? [] : [first];
}

function dockerReads(args: string[]): boolean {
  if (args.some((a) => /^(-f|--follow|-H|--host.*|--context.*|-c)$/.test(a))) return false;
  const [first, second] = positional(args);
  if (first === undefined) return false;
  if (/^(ps|images|logs|inspect|version|info|top|port|diff|history)$/.test(first)) return true;
  if (first === 'stats') return args.includes('--no-stream');
  if (/^(network|volume|container|image|system|context)$/.test(first)) return /^(ls|list|inspect|df|info|history|logs|top|port)$/.test(second ?? '');
  if (first === 'compose') return /^(ps|logs|config|images|top|version|ls)$/.test(second ?? '');
  return false;
}

function gitReads(args: string[]): boolean {
  // `-c`, `-C`, `--git-dir` and the like come before the subcommand: not for a reader.
  if (args[0] === '--no-pager') return gitReads(args.slice(1));
  if (args[0]?.startsWith('-')) return args.length === 1 && args[0] === '--version';
  const [sub, ...rest] = args;
  if (sub === undefined) return false;
  if (rest.some((a) => /^(--output(=.*)?|--ext-diff|--textconv|-e|--edit|--exec.*|--upload-pack.*)$/.test(a))) return false;
  const pos = positional(rest);
  switch (sub) {
    case 'status':
    case 'log':
    case 'diff':
    case 'show':
    case 'rev-parse':
    case 'describe':
    case 'blame':
    case 'ls-files':
    case 'shortlog':
    case 'reflog':
      return sub !== 'reflog' || pos.length === 0 || pos[0] === 'show';
    case 'branch':
      return pos.length === 0 && rest.every((a) => /^(-a|--all|-r|--remotes|-v|-vv|--verbose|--list|-l|--show-current|--merged|--no-merged|--contains|--color.*|--no-color|--sort.*)$/.test(a));
    case 'tag':
      return rest.every((a) => /^(-l|--list|-n\d*|--sort.*|--contains|--points-at)$/.test(a)) && pos.length <= 1;
    case 'remote':
      return pos.length === 0 ? rest.every((a) => /^(-v|--verbose)$/.test(a)) : /^(show|get-url)$/.test(pos[0]);
    case 'config':
      return rest.some((a) => /^(--get.*|-l|--list)$/.test(a)) && rest.every((a) => !/^(--add|--unset.*|--replace-all|--remove-section|--rename-section|-e|--edit)$/.test(a));
    case 'stash':
      return /^(list|show)$/.test(pos[0] ?? '');
    default:
      return false;
  }
}

export interface SimpleCommand {
  words: string[];
  /** It has an unquoted `*`, `?` or `[`. */
  globbed: boolean;
}

/** Characters that mean something to some shell; after a backslash they would be read
 *  differently by bash (escaped) and PowerShell (a backslash, then the character). */
const META = new Set(['|', ';', '&', '<', '>', '(', ')', '{', '}', '$', '`', '"', "'", '#', '!', '\n', '\r', '\\']);

/** Splits a command line into its simple commands (at unquoted `|`, `||`, `&&`, `;`,
 *  newlines) and their words, unquoted. Undefined when the line does something a reader
 *  must not — a write redirect, command or process substitution, a subshell or block,
 *  a background job, history expansion — or when bash and PowerShell would split it
 *  differently. */
export function splitCommands(line: string): SimpleCommand[] | undefined {
  const commands: SimpleCommand[] = [];
  let words: string[] = [];
  let globbed = false;
  let word = '';
  let inWord = false;
  const endWord = (): void => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  /** False for an empty command (`| x`, `a && && b`). */
  const endCommand = (): boolean => {
    endWord();
    if (words.length === 0) return false;
    commands.push({ words, globbed });
    words = [];
    globbed = false;
    return true;
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (ch === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return undefined;
      word += line.slice(i + 1, close);
      inWord = true;
      i = close;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < line.length && line[j] !== '"'; j++) {
        const c = line[j];
        // `\"` ends the string in PowerShell but not in bash; `$(`, backticks and `!` run
        // or expand something in bash.
        // A variable's value is unknown here, so `"$x"` could be any argument at all.
        if (c === '\\' || c === '`' || c === '!' || c === '$') return undefined;
        word += c;
      }
      if (j >= line.length) return undefined;
      inWord = true;
      i = j;
    } else if (ch === '\\') {
      if (next === undefined || META.has(next)) return undefined;
      // Read as bash would (`\-delete` is `-delete` there), so a flag can't hide behind a
      // backslash; in PowerShell it is a path (`C:\logs`), which the checks don't mind.
      word += next;
      inWord = true;
      i++;
    } else if (ch === '`' || ch === '!' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || ch === '$') {
      // Substitutions, subshells, blocks, history expansion, and variables: `$x` is
      // unknown here and splits into any words (`find .$IFS-delete`).
      return undefined;
    } else if (ch === '<') {
      // Reading a file in is fine; process substitution and here-docs are not.
      if (next === '(' || next === '<') return undefined;
      endWord();
    } else if (ch === '>') {
      // Only throwing output away or joining streams: `2>/dev/null`, `>/dev/null`, `2>&1`.
      if (inWord && !/^[0-9]$/.test(word)) return undefined;
      word = '';
      inWord = false;
      const m = /^(&[12](?![0-9])|\s*\/dev\/null(?![^\s|;&])|\s*\$null(?![^\s|;&])|\s*nul(?![^\s|;&]))/i.exec(line.slice(i + 1));
      if (!m) return undefined;
      i += m[0].length;
    } else if (ch === '|' || ch === ';' || ch === '&' || ch === '\n') {
      if ((ch === '|' && next === '|') || (ch === '&' && next === '&')) i++;
      else if (ch === '&') return undefined; // would leave something running in the background
      if (!endCommand()) {
        if (ch === '\n' || ch === ';') continue;
        return undefined;
      }
    } else if (ch === ' ' || ch === '\t' || ch === '\r') {
      endWord();
    } else if (ch === '#' && !inWord) {
      const nl = line.indexOf('\n', i);
      if (nl < 0) break;
      i = nl - 1;
    } else {
      // An unquoted glob turns into file names, which could look like flags.
      if (ch === '*' || ch === '?' || ch === '[') globbed = true;
      word += ch;
      inWord = true;
    }
  }
  endCommand();
  return commands;
}

function commandReads({ words, globbed }: SimpleCommand): boolean {
  let rest = words;
  // `sudo` only in front of a reader, without options that change who or what runs.
  if (rest[0] === 'sudo') {
    rest = rest.slice(1);
    while (rest[0]?.startsWith('-')) {
      if (!/^(-n|--non-interactive)$/.test(rest[0])) return false;
      rest = rest.slice(1);
    }
  }
  const [program, ...args] = rest;
  if (!program) return false;
  // `VAR=value cmd` and a program from some other folder (`./cat`, `/tmp/x/ls`) are not
  // the reader the name promises; the system's own folders are fine.
  if (program.includes('=')) return false;
  if (/[\\/]/.test(program) && !/^\/(usr\/)?s?bin\/[^/]+$/.test(program)) return false;
  const name = program.replace(/^.*\//, '').toLowerCase();
  const check = Object.hasOwn(PROGRAMS, name) ? PROGRAMS[name] : undefined;
  if (!check) return false;
  // File names from a glob could pass for flags: only for programs that no flag turns
  // into a writer.
  if (globbed && check !== any) return false;
  return check(args);
}

/** Whether every part of `command` only reads. */
export function isReadOnly(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  const commands = splitCommands(trimmed);
  if (!commands || commands.length === 0) return false;
  return commands.every(commandReads);
}
