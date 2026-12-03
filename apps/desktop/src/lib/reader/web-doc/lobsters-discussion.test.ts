// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  buildLobstersDiscussion,
  extractLobstersTitle,
  isLobstersStoryUrl,
} from './lobsters-discussion'
import { normalizeWebDocStandaloneFigures } from './web-doc-chrome'

const SAMPLE_LOBSTERS_HTML = `<!doctype html>
<html>
  <head><title>NSA Advises Immediate Transition | Lobsters</title></head>
  <body>
    <li id="story_ysw16u" class="story">
      <div class="story_liner">
        <div class="voters"><a class="upvoter" href="/login">146</a></div>
        <div class="details">
          <h2 class="link"><a href="https://nsa.gov/post">NSA Advises Immediate Transition</a></h2>
          <ul class="tags">
            <li><a class="tag" href="/t/cryptography">cryptography</a></li>
            <li><a class="tag" href="/t/security">security</a></li>
          </ul>
          <a class="domain" href="/domains/nsa.gov">nsa.gov</a>
          <div class="byline">
            <span>via</span>
            <a aria-hidden="true" href="/~boramalper"><img class="avatar" src="/avatars/boramalper-16.png" width="16" height="16"></a>
            <a class="u-author" href="/~boramalper">boramalper</a>
            <time datetime="2026-12-02 10:29:47">2026-12-02 10:29:47</time>
            <details class="caches"><summary>caches</summary><ul><li><a href="https://web.archive.org">archive</a></li></ul></details>
          </div>
        </div>
      </div>
    </li>
    <ol class="comments comments1">
      <li class="comments_subtree">
        <div class="comment_form_container"><form><textarea>You must be logged in</textarea></form></div>
      </li>
      <li class="comments_subtree" id="comments-ysw16u">
        <ol class="comments" id="story_comments">
          <li class="comments_subtree">
            <div id="c_abc" data-shortid="abc" class="comment">
              <div class="voters"><a class="upvoter" href="/login">73</a></div>
              <div class="details">
                <div class="byline">
                  <a aria-hidden="true" href="/~chc4"><img class="avatar" src="/avatars/chc4-16.png" width="16" height="16"></a>
                  <a href="/~chc4">chc4</a>
                  <time datetime="2026-12-02 13:40:51">2026-12-02 13:40:51</time>
                </div>
                <div class="comment_text"><p>Top level insight about PQC.</p></div>
              </div>
            </div>
            <ol class="comments">
              <li class="comments_subtree">
                <div id="c_def" data-shortid="def" class="comment">
                  <div class="voters"><a class="upvoter" href="/login">12</a></div>
                  <div class="details">
                    <div class="byline">
                      <a href="/~alice">alice</a>
                      <time datetime="2026-12-02 14:00:00">2026-12-02 14:00:00</time>
                    </div>
                    <div class="comment_text"><p>Nested reply with nuance.</p></div>
                  </div>
                </div>
              </li>
            </ol>
          </li>
        </ol>
      </li>
    </ol>
  </body>
</html>`

describe('lobsters-discussion', () => {
  it('detects Lobsters story URLs accurately', () => {
    expect(isLobstersStoryUrl('https://lobste.rs/s/ysw16u/nsa_advises')).toBe(true)
    expect(isLobstersStoryUrl('https://lobste.rs/hottest')).toBe(false)
    expect(isLobstersStoryUrl('https://news.ycombinator.com/item?id=123')).toBe(false)
  })

  it('rebuilds nested comment tree without avatars, caches, or login forms', () => {
    const doc = new DOMParser().parseFromString(SAMPLE_LOBSTERS_HTML, 'text/html')
    expect(extractLobstersTitle(doc)).toBe('NSA Advises Immediate Transition')

    const article = buildLobstersDiscussion(doc, 'https://lobste.rs/s/ysw16u/nsa_advises')
    expect(article).not.toBeNull()
    const html = article!.innerHTML
    expect(html).toContain('NSA Advises Immediate Transition')
    expect(html).toContain('146 分')
    expect(html).toContain('#cryptography')
    expect(html).toContain('Top level insight about PQC.')
    expect(html).toContain('Nested reply with nuance.')
    expect(html).not.toContain('caches')
    expect(html).not.toContain('You must be logged in')
    expect(article!.querySelectorAll('img')).toHaveLength(0)

    const topHead = article!.querySelector('h3.hn-comment-heading')
    expect(topHead?.textContent).toContain('chc4')
    expect(article!.querySelector('.hn-comment-children .hn-comment-author')?.textContent).toBe('alice')
  })

  it('does not promote small avatar images into centered standalone figures', () => {
    const doc = new DOMParser().parseFromString(
      '<div><p><img class="avatar" src="/avatars/u-16.png" width="16" height="16"></p><p><img src="/diagram.png" width="600" height="400"></p></div>',
      'text/html',
    )
    const root = doc.body.firstElementChild as HTMLElement
    normalizeWebDocStandaloneFigures(root)
    expect(root.querySelectorAll('figure.web-doc-figure')).toHaveLength(1)
    expect(root.querySelector('figure.web-doc-figure img')?.getAttribute('src')).toBe('/diagram.png')
  })
})
