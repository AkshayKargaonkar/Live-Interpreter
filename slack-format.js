// Live Interpreter – Slack message formatting (shared by background.js and the side panel).
// Slack "mrkdwn": *bold*, _italic_, • bullets.
'use strict';

const LISlack = (() => {
  const hm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', weekday: 'short' });

  function sections(n) {
    const list = (a) => (a || []).filter(Boolean);
    return [
      ['Overview', n.overview ? [n.overview] : [], 'p'],
      ['Key points', list(n.key_points)],
      ['Decisions', list(n.decisions)],
      ['Action items', list(n.action_items).map((a) => (typeof a === 'string' ? { task: a } : a)), 'actions'],
      ['Open questions', list(n.open_questions)],
    ];
  }

  // The summary as one Slack message.
  function summaryText(m) {
    const su = m.summary;
    const blocks = su.lang === 'both' ? [su.data.en, su.data.ja].filter(Boolean) : [su.data];
    const out = [];
    blocks.forEach((n, i) => {
      if (i) out.push('', '———', '');
      const mins = m.endedAt ? Math.max(1, Math.round((m.endedAt - m.startedAt) / 60000)) : null;
      out.push(`:memo: *${n.title || m.title}*`, `_${day(m.startedAt)} ${hm(m.startedAt)}${mins ? ` · ${mins} min` : ''}${m.speakers && m.speakers.count ? ` · ${m.speakers.count} speakers` : ''}_`);
      for (const [name, items, kind] of sections(n)) {
        if (!items.length) continue;
        out.push('', `*${name}*`);
        if (kind === 'p') out.push(items[0]);
        else if (kind === 'actions') items.forEach((a) => out.push(`• ☐ ${a.task}${a.owner || a.due ? ` — ${[a.owner, a.due].filter(Boolean).join(' · ')}` : ''}`));
        else items.forEach((t) => out.push(`• ${t}`));
      }
    });
    return out.join('\n');
  }

  // Transcript lines: speaker-labelled if available, otherwise the live captions.
  function transcript(m, savedLines) {
    const sp = m.speakers && m.speakers.segments && m.speakers.segments.length ? m.speakers.segments : null;
    if (sp) {
      let part = 1;
      const lines = sp.map((s) => {
        const head = s.part !== part ? `_— Part ${(part = s.part)} (speaker numbers restart) —_\n` : '';
        return `${head}*${s.speaker || 'Speaker ?'}*${s.t ? ' (' + hm(s.t) + ')' : ''}: ${s.text}`;
      });
      return { title: `:speaking_head_in_silhouette: *Transcript — ${m.speakers.count || '?'} speakers*`, lines };
    }
    const lines = (savedLines || m.lines || []).map((l) => `(${hm(l.t)}) ${l.src}`);
    return { title: ':speech_balloon: *Transcript (live captions)*', lines };
  }

  // Split into Slack-sized messages.
  function chunk(title, lines, max = 3800, maxMsgs = 8) {
    const out = [];
    let cur = title;
    for (const l of lines) {
      if (cur.length + l.length + 1 > max) {
        out.push(cur);
        if (out.length >= maxMsgs) { out[out.length - 1] += '\n_…transcript cut here — full version via Save .md in the extension_'; return out; }
        cur = l;
      } else cur += '\n' + l;
    }
    if (lines.length) out.push(cur);
    return out;
  }

  // Paste into https://api.slack.com/apps → Create New App → From a manifest.
  const appManifest = {
    display_information: {
      name: 'Live Interpreter',
      description: 'Meeting summaries and speaker-labelled transcripts from the Live Interpreter Chrome extension.',
      background_color: '#2563eb',
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: true },
      bot_user: { display_name: 'Live Interpreter', always_online: false },
    },
    oauth_config: { scopes: { bot: ['chat:write', 'im:write'] } },
    settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  };

  const errors = {
    invalid_auth: 'The bot token is wrong or was revoked — copy the "Bot User OAuth Token" (xoxb-…) again.',
    not_authed: 'Add the bot token (xoxb-…) in Settings.',
    token_revoked: 'The app was uninstalled or its token revoked — reinstall it and copy the new token.',
    account_inactive: 'The app was uninstalled or its token revoked — reinstall it and copy the new token.',
    channel_not_found: 'Slack can\'t find that ID. For yourself use your member ID (your profile → ⋯ → Copy member ID); for a channel use its channel ID.',
    not_in_channel: 'Invite the app to that channel first: type /invite @Live Interpreter in the channel.',
    is_archived: 'That channel is archived.',
    missing_scope: 'The app is missing a permission — recreate it from the copied app setup and reinstall.',
    restricted_action: 'Your workspace doesn\'t allow this app to post there.',
    msg_too_long: 'The message was too long for Slack.',
    ratelimited: 'Slack is rate-limiting — try again in a minute.',
  };

  return { summaryText, transcript, chunk, appManifest, errors };
})();
