// UI translations. Source strings are English; this file holds the Czech translations.
// Used by the main process (require) and the renderer (<script>, global I18N).
// t('Text with {name}', { name }) – unknown strings fall back to English.
(function (root) {
  const CS = {
    // session status
    'waiting for you': 'čeká na tebe',
    'working': 'pracuje',
    'done': 'hotovo',
    'ready': 'připraveno',
    'not running': 'neběží',
    'running': 'běží',
    'now': 'teď',
    '{n} waiting for you': '{n} čeká na tebe',
    '{n} waiting': '{n} čeká',
    '{n} working': '{n} pracuje',
    '{n} done': '{n} hotovo',
    'Enter in terminal = resume': 'Enter v terminálu = obnovit',
    'finished': 'dokončeno',

    // sidebar and items
    'Stop process': 'Ukončit proces',
    'Resume conversation': 'Obnovit konverzaci',
    'Start': 'Spustit',
    'Start a new conversation in the same folder': 'Spustit novou konverzaci ve stejné složce',
    'Remove from list': 'Odebrat ze seznamu',
    'Open folder': 'Otevřít složku',
    'Rename folder': 'Přejmenovat složku',
    'Delete folder (sessions stay in the list)': 'Zrušit složku (session zůstanou v seznamu)',
    'Drag sessions here': 'Přetáhni sem session',
    'New folder': 'Nová složka',
    '+ folder': '+ složka',
    'New folder in the list': 'Nová složka v seznamu',
    '+ New': '+ Nová',
    'New session (Ctrl+Shift+T)': 'Nová session (Ctrl+Shift+T)',
    'Settings – main agent and CLI status': 'Nastavení – hlavní agent a stav CLI',
    'new': 'nová',
    'switch': 'přepnout',
    'rename': 'přejmenovat',
    'Account limits': 'Limity účtu',

    // empty state
    'What are we working on?': 'Na čem budeme pracovat?',
    'Open an agent in a project folder – all sessions then live in the left panel.': 'Otevři agenta ve složce projektu – všechny session pak máš v levém panelu.',
    '+ New session': '+ Nová session',

    // flashes
    'Uploading image to the remote machine…': 'Nahrávám obrázek na vzdálený stroj…',
    'Image upload failed': 'Nahrání obrázku selhalo',
    'Uploading {n} file(s) to the remote machine…': 'Nahrávám {n} soubor(y) na vzdálený stroj…',
    'File upload failed': 'Nahrání souborů selhalo',
    'Copied': 'Zkopírováno',
    'Copy failed': 'Kopírování se nepovedlo',

    // top bar
    'Model': 'Model',
    'Change model': 'Změnit model',
    'Model (session not running)': 'Model (session neběží)',
    'Git branch': 'Git větev',
    'Context window usage: {pct} %': 'Zaplnění kontextového okna: {pct} %',
    'Cost of this session (API equivalent)': 'Cena této session (API ekvivalent)',
    'Preview': 'Náhled',
    'Replies with markdown and math (Ctrl+Shift+M)': 'Odpovědi s markdownem a vzorci (Ctrl+Shift+M)',

    // limits
    '7 days': '7 dní',
    '{who} account limits': 'Limity účtu {who}',
    'resets in {d} d {h} h': 'reset za {d} d {h} h',
    'resets in {h} h {m} min': 'reset za {h} h {m} min',

    // model menu
    'most capable': 'nejschopnější',
    'faster, cheaper': 'rychlejší, levnější',
    'fastest': 'nejrychlejší',
    'Default': 'Výchozí',
    'from settings': 'podle nastavení',
    'Model and effort picker in Claude…': 'Výběr modelu a effortu v Claude…',
    'Claude is working – the change applies to the next message.': 'Claude právě pracuje – změna se projeví u další zprávy.',

    // new session dialog
    'New session': 'Nová session',
    'Claude over SSH': 'Claude přes SSH',
    'Terminal over SSH': 'Terminál přes SSH',
    'Host (from ~/.ssh/config or user@host)': 'Host (z ~/.ssh/config nebo user@host)',
    'Reload folders': 'Znovu načíst složky',
    'Load folders': 'Načíst složky',
    'Folder – type to filter, or paste a full path': 'Složka – piš pro filtr, nebo vlož celou cestu',
    'Remote folder – type to filter, or enter a path (~/project)': 'Vzdálená složka – piš pro filtr, nebo zadej cestu (~/projekt)',
    'Choose folder…': 'Vybrat složku…',
    'Browse…': 'Procházet…',
    'Session name (optional)': 'Název session (volitelné)',
    'Terminal': 'Terminál',

    // Git panel
    'Git branch – click to commit, push or open a pull request': 'Git větev – kliknutím commit, push nebo pull request',
    'Commit message': 'Zpráva commitu',
    'Let the agent commit': 'Ať commitne agent',
    "Puts a request into the agent's prompt (you send it with Enter)": 'Vloží žádost do promptu agenta (odešleš ji Enterem)',
    'Commit': 'Commit',
    'Commit and push': 'Commit a push',
    'Push': 'Push',
    'Pull request…': 'Pull request…',
    'Pull request title': 'Název pull requestu',
    'Description (optional)': 'Popis (volitelné)',
    "Base branch (default: the repository's default branch)": 'Cílová větev (výchozí: hlavní větev repozitáře)',
    'Draft': 'Koncept',
    'Create pull request': 'Vytvořit pull request',
    'Commit takes all changes in the folder (git add -A).': 'Commit vezme všechny změny ve složce (git add -A).',
    'Refresh': 'Obnovit',
    'loading…': 'načítám…',
    'This folder is not a git repository.': 'Tahle složka není git repozitář.',
    'not pushed yet': 'zatím nepushnuto',
    'no remote': 'bez vzdáleného repozitáře',
    'PR #{n} · {state}': 'PR #{n} · {state}',
    'No uncommitted changes.': 'Žádné necommitnuté změny.',
    'new file': 'nový',
    'deleted': 'smazáno',
    'added': 'přidáno',
    'renamed': 'přejmenováno',
    'modified': 'změněno',
    '…and {n} more': '…a dalších {n}',
    '(no differences)': '(žádné rozdíly)',
    'Nothing to commit': 'Není co commitnout',
    'The repository has no remote': 'Repozitář nemá vzdálený repozitář',
    'Nothing to push': 'Není co pushnout',
    'Needs the GitHub CLI (gh), installed and signed in': 'Potřebuje GitHub CLI (gh), nainstalované a přihlášené',
    'This branch already has a pull request': 'Tahle větev už pull request má',
    'Working…': 'Pracuji…',
    'Write a commit message first.': 'Nejdřív napiš zprávu commitu.',
    'Pushed.': 'Pushnuto.',
    'Pull request created:': 'Pull request vytvořen:',
    'New git worktree': 'Nový git worktree',
    'Branch (default: session name)': 'Větev (výchozí: název session)',
    "The session gets its own copy of the repository on a separate branch, so agents working in parallel do not touch each other's files":
      'Session dostane vlastní kopii repozitáře na samostatné větvi, takže si souběžně pracující agenti nepřepisují soubory',
    'Git worktree': 'Git worktree',
    'git is not installed': 'git není nainstalovaný',
    '{dir} is not a git repository': '{dir} není git repozitář',
    '"{branch}" is not a valid branch name': '„{branch}“ není platný název větve',
    'Missing host': 'Chybí server',
    'Folder does not exist': 'Složka neexistuje',
    'Remove session and worktree': 'Odebrat session i worktree',
    'Remove session only': 'Odebrat jen session',
    'Also delete the worktree of "{name}"?': 'Smazat i worktree session „{name}“?',
    'The folder {dir} will be deleted. Branch "{branch}" and its commits are kept. A worktree with uncommitted changes is never deleted.':
      'Složka {dir} se smaže. Větev „{branch}“ i její commity zůstanou. Worktree s necommitnutými změnami se nikdy nesmaže.',
    'The worktree was kept': 'Worktree zůstal zachován',
    '↑↓ select · Enter create · Esc cancel': '↑↓ výběr · Enter vytvořit · Esc zrušit',
    'Cancel': 'Zrušit',
    'Create': 'Vytvořit',
    'Loading folders from {host}…': 'Načítám složky z {host}…',
    'Connection failed: {err}': 'Připojení selhalo: {err}',
    'unknown error': 'neznámá chyba',
    'recent': 'nedávné',

    // terminal notices
    '{kind} session “{name}” is not running.': '{kind} session „{name}“ neběží.',
    'Terminal “{name}” is not running.': 'Terminál „{name}“ neběží.',
    'Last prompt: {p}': 'Poslední prompt: {p}',
    'Enter = start': 'Enter = spustit',
    'Enter = resume conversation': 'Enter = obnovit konverzaci',
    '[process exited{code} – Enter = restart]': '[proces skončil{code} – Enter = znovu spustit]',
    ' (code {code})': ' (kód {code})',
    'Failed to start {file}: {err}': 'Nepodařilo se spustit {file}: {err}',
    '{cli} CLI is not installed (see ⚙ Settings).': '{cli} CLI není nainstalované (viz ⚙ Nastavení).',

    // preview
    'What to show': 'Co zobrazit',
    'Conversation': 'Konverzace',
    'Reload': 'Načíst znovu',
    'Close (Ctrl+Shift+M)': 'Zavřít (Ctrl+Shift+M)',
    'Preview is only for agent sessions.': 'Náhled je jen pro session s agentem.',
    'Could not load the conversation.': 'Konverzaci se nepodařilo načíst.',
    'No reply yet.': 'Zatím tu není žádná odpověď.',
    'No conversation yet.': 'Zatím tu není žádná konverzace.',
    'Invalid agent.': 'Neplatný agent.',
    'The agent is starting…': 'Agent se teprve spouští…',
    'The session no longer exists.': 'Session už neexistuje.',
    'Antigravity is starting…': 'Antigravity se rozbíhá…',
    'Claude is starting…': 'Claude se rozbíhá…',
    'Codex is starting…': 'Codex se rozbíhá…',
    'Could not load the agent log.': 'Záznam agenta se nepodařilo načíst.',
    'Could not load the conversation from the server.': 'Konverzaci na serveru se nepodařilo načíst.',
    'image': 'obrázek',
    '(truncated)': '(zkráceno)',
    'error': 'chyba',

    // agent activity (sidebar rows, preview tool names)
    'command': 'příkaz',
    'editing files': 'úprava souborů',
    'edit': 'úprava',
    'change': 'změna',
    'reading': 'čtení',
    'search': 'hledání',
    'browser': 'prohlížeč',
    'tool': 'nástroj',
    'step': 'krok',
    'queued': 've frontě',
    'starting': 'spouštím',
    'waiting until it is free': 'čeká, až dopracuje',
    'writing': 'píše',
    '↔ chat': '↔ chat',

    // settings
    'Settings': 'Nastavení',
    'The main agent runs in the terminal of new sessions; the other enabled ones are available to it as subagents.': 'Hlavní agent běží v terminálu nových session, ostatní zapnuté má k dispozici jako subagenty.',
    'Language': 'Jazyk',
    'Refresh status': 'Obnovit stav',
    'Re-check CLI status': 'Znovu zjistit stav CLI',
    'Done': 'Hotovo',
    'checking…': 'zjišťuji…',
    'not installed': 'není nainstalované',
    'installed': 'nainstalované',
    'signed in': 'přihlášené',
    'not signed in': 'nepřihlášené',
    'Sign in: {hint}': 'Přihlášení: {hint}',
    'type /login in Claude': 'v Claude napiš /login',
    'run agy and choose Google OAuth': 'spusť agy a vyber Google OAuth',
    'main': 'main',
    'subagent': 'subagent',
    'Main agent of new sessions': 'Hlavní agent nových session',
    'Available as a subagent to the other main agents': 'K dispozici jako subagent pro ostatní hlavní agenty',
    'Sign in': 'Přihlásit',
    'Opens a terminal with: {cmd}': 'Otevře terminál s přihlášením: {cmd}',
    'sign in {name}': 'přihlášení {name}',
    '{pct} % of the weekly limit left': 'zbývá {pct} % týdenního limitu',
    'Agents in the same folder can message each other': 'Agenti ve stejné složce si můžou psát',
    ' – each session gets a <code>peer</code> agent: “call agent XY” puts the message into XY’s chat and returns its reply.': ' – session dostane agenta <code>peer</code>: „zavolej agenta XY“ vloží zprávu do chatu XY a jeho odpověď vrátí.',
    'Changing the main agent applies to new sessions; subagents to sessions started afterwards.': 'Změna hlavního agenta platí pro nové session; subagenti pro session spuštěné potom.',

    // updates
    'New version {v} is ready': 'Nová verze {v} je připravená',
    'New version {v} is available': 'Je dostupná nová verze {v}',
    'Download': 'Stáhnout',
    'Restart and update': 'Restartovat a aktualizovat',
    'Orch closes, installs the new version and starts again. Running sessions resume after the restart.': 'Orch se zavře, nainstaluje novou verzi a znovu spustí. Běžící session se po startu obnoví.',
    'Installing…': 'Instaluji…',
    'Downloading new version {v}{pct}…': 'Stahuji novou verzi {v}{pct}…',

    // notifications and dialogs (main process)
    '{name} – waiting for you': '{name} – čeká na tebe',
    '{name} – done': '{name} – hotovo',
    'Close': 'Zavřít',
    '{n} session(s) running. Close anyway?': 'Běží {n} session. Opravdu zavřít?',
    'Sessions can be resumed next time (the conversations continue).': 'Session půjde po dalším spuštění obnovit (pokračují v konverzaci).',
    'Folder': 'Složka',
  };

  let lang = 'en';
  function t(s, vars) {
    let out = (lang === 'cs' && CS[s] !== undefined) ? CS[s] : s;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
    return out;
  }
  // number of agents: "1 agent / 3 agents", Czech has three forms
  function agents(n) {
    if (lang !== 'cs') return `${n} ${n === 1 ? 'agent' : 'agents'}`;
    return `${n} ${n === 1 ? 'agent' : n < 5 ? 'agenti' : 'agentů'}`;
  }
  const api = { t, agents, setLang: (l) => { lang = l === 'cs' ? 'cs' : 'en'; }, lang: () => lang, CS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.I18N = api;
})(this);
