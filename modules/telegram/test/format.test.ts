import { describe, it, expect } from 'vitest';
import { escapeHtml, splitMessage, redact, topicTitle, statusEmoji } from '../src/format.js';
describe('format', () => {
  it('escapes html', () => { expect(escapeHtml('a<b>&"c')).toBe('a&lt;b&gt;&amp;"c'); });
  it('splits long text on newlines under the limit', () => {
    const line = 'x'.repeat(100); const text = Array(100).fill(line).join('\n');
    const parts = splitMessage(text, 4096);
    expect(parts.length).toBe(3); expect(parts.every(p => p.length <= 4096)).toBe(true);
    expect(parts.join('\n')).toBe(text);
  });
  it('hard-splits a single huge line without breaking entities', () => {
    const t = escapeHtml('<'.repeat(5000)); const parts = splitMessage(t, 4096);
    expect(parts.every(p => p.length <= 4096 && !/&[a-z]*$/.test(p))).toBe(true);
    expect(parts.join('')).toBe(t);
  });
  it('redacts secret shapes', () => {
    const s = redact('key sk-' + 'ant-oat01-FAKEFAKEFAKEFAKEFAKEFAKE0000 and crsr_FAKE0000000000000000000000000000 and 1234567890' + ':AAFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE00 and rsk_FAKE0000000000000000000 gh' + 'p_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE00');
    expect(s).not.toMatch(/sk-ant|crsr_0|AAHq|rsk_01|ghp_a/);
    expect(s.match(/\[redacted\]/g)?.length).toBe(5);
  });
  it('redacts telegram token in a bot API URL', () => {
    const u = 'https://api.telegram.org/bot1234567890:AAFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE00/sendMessage';
    expect(redact(u)).toBe('https://api.telegram.org/bot[redacted]/sendMessage');
  });
  it('safeCut never returns 0 and split terminates without losing characters', () => {
    const t = '&amp;'.repeat(10);
    const parts = splitMessage(t, 4);
    expect(parts.join('')).toBe(t);
    expect(parts.every(p => p.length > 0)).toBe(true);
  });
  it('builds topic titles', () => {
    expect(topicTitle('running', 'acme', 'preview-deploy')).toBe('🟢 acme · preview-deploy');
    expect(topicTitle('idle', '', 'my chat')).toBe('⏸ my chat');
    expect(topicTitle('needs_you', 'p', 'x'.repeat(300)).length).toBeLessThanOrEqual(128);
    expect(statusEmoji('failed')).toBe('❌');
  });
  it('redacts OpenAI/OpenRouter, AWS, PEM and Bearer shapes (FAKE values)', () => {
    const pem = '-----BEGIN RSA PRIVATE' + ' KEY-----\nFAKEFAKEFAKE\nFAKE\n-----END RSA PRIVATE KEY-----';
    const s = redact(`a sk-or-v1FAKEFAKEFAKEFAKEFAKE00 b sk-proj-FAKE_FAKE-FAKEFAKEFAKE00 c ${'AKIA'}FAKEFAKEFAKE0000 d ${pem} e Authorization: Bearer FAKE.FAKE-FAKE_FAKEFAKEFAKE== f`);
    expect(s).not.toMatch(/sk-or-|sk-proj-|AKIA|PRIVATE KEY|FAKE\.FAKE/);
    expect(s.match(/\[redacted\]/g)?.length).toBe(5);
    expect(s).toContain('Authorization: [redacted] f');
    expect(redact('Bearer short')).toBe('Bearer short');
  });
  it('topic titles are redacted before truncation', () => {
    const t = topicTitle('running', 'p', `deploy ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE00 ${'x'.repeat(200)}`);
    expect(t).not.toContain('ghp_');
    expect(t).toContain('[redacted]');
    const cut = topicTitle('running', 'p', `${'y'.repeat(100)} sk-${'ant'}-oat01-FAKEFAKEFAKEFAKEFAKEFAKE0000`);
    expect(cut).not.toMatch(/sk-ant/);
  });
});
