/**
 * Lobsters（lobste.rs）讨论页专用抽取。
 *
 * Lobsters 帖子与评论包含大量行内 16×16 头像、`caches` 折叠菜单、投票数字与合并帖元数据，
 * 通用 Readability 会把小头像居中放大成孤立图片并打碎嵌套回复树。
 * 这里直接按 `li.story` + 递归 `ol.comments > li.comments_subtree` 重建干净的嵌套评论树，
 * 复用与 Hacker News 一致的讨论区排版样式。
 */

export function isLobstersStoryUrl(pageUrl: string | undefined): boolean {
  if (!pageUrl) return false
  try {
    const url = new URL(pageUrl)
    return (url.hostname === 'lobste.rs' || url.hostname === 'www.lobste.rs') && /^\/s\/[a-z0-9]+/i.test(url.pathname)
  } catch {
    return false
  }
}

function normalizeSpace(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeTypography(html: string): string {
  return html.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
}

export function extractLobstersTitle(doc: Document): string | null {
  const title = normalizeSpace(doc.querySelector('li.story .details h2.link a, .story .link a')?.textContent)
  if (title) return title
  const fallback = normalizeSpace(doc.querySelector('title')?.textContent)
  return fallback ? fallback.replace(/\s*\|\s*Lobsters\s*$/i, '') : null
}

function extractCommentAuthor(commentEl: Element): string {
  const links = Array.from(commentEl.querySelectorAll<HTMLAnchorElement>('.byline a[href*="/~"]'))
  for (const link of links) {
    if (link.getAttribute('aria-hidden') === 'true') continue
    const name = normalizeSpace(link.textContent)
    if (name) return name
  }
  return normalizeSpace(commentEl.querySelector('.byline .u-author')?.textContent)
}

function buildCommentNode(doc: Document, subtreeLi: Element, depth: number): HTMLElement | null {
  const commentEl = Array.from(subtreeLi.children).find(
    (child) => child.tagName === 'DIV' && child.classList.contains('comment'),
  )
  const nestedLists = Array.from(subtreeLi.children).filter(
    (child) => child.tagName === 'OL' && child.classList.contains('comments'),
  )

  // 外层包裹节点（如 id="comments-xxxx" 只含一个 <ol class="comments"> 而没有直接 div.comment）
  if (!commentEl) {
    if (nestedLists.length === 0) return null
    const fragment = doc.createElement('div')
    for (const ol of nestedLists) {
      for (const childLi of Array.from(ol.children)) {
        if (childLi.tagName !== 'LI') continue
        const built = buildCommentNode(doc, childLi, depth)
        if (built) fragment.appendChild(built)
      }
    }
    return fragment.childElementCount > 0 ? fragment : null
  }

  const textEl = commentEl.querySelector<HTMLElement>('.comment_text')
  if (!textEl || !normalizeSpace(textEl.textContent)) return null

  const comment = doc.createElement('div')
  comment.className = 'hn-comment'

  const topLevel = depth === 0
  const head = doc.createElement(topLevel ? 'h3' : 'div')
  head.className = topLevel ? 'hn-comment-head hn-comment-heading' : 'hn-comment-head'
  const shortId = commentEl.getAttribute('data-shortid') || commentEl.getAttribute('id')
  if (topLevel && shortId) head.id = `lobsters-comment-${shortId}`

  const author = extractCommentAuthor(commentEl)
  const score = normalizeSpace(commentEl.querySelector('.voters .upvoter')?.textContent)
  const timeEl = commentEl.querySelector('.byline time')
  const age = normalizeSpace(timeEl?.textContent || timeEl?.getAttribute('datetime'))

  if (author) {
    const name = doc.createElement('span')
    name.className = 'hn-comment-author'
    name.textContent = author
    head.appendChild(name)
  }
  const metaPieces = [score && /^\d+$/.test(score) ? `${score} 分` : '', age].filter(Boolean)
  if (metaPieces.length > 0) {
    const meta = doc.createElement('span')
    meta.className = 'hn-comment-age'
    meta.textContent = metaPieces.join(' · ')
    head.appendChild(doc.createTextNode(' '))
    head.appendChild(meta)
  }
  comment.appendChild(head)

  const body = doc.createElement('div')
  body.className = 'hn-comment-body'
  body.innerHTML = normalizeTypography(textEl.innerHTML)
  // 清理评论正文里可能混入的装饰性小头像
  for (const img of Array.from(body.querySelectorAll('img.avatar'))) {
    img.remove()
  }
  comment.appendChild(body)

  const children = doc.createElement('div')
  children.className = 'hn-comment-children'
  for (const ol of nestedLists) {
    for (const childLi of Array.from(ol.children)) {
      if (childLi.tagName !== 'LI') continue
      const built = buildCommentNode(doc, childLi, depth + 1)
      if (!built) continue
      if (built.classList.contains('hn-comment')) {
        children.appendChild(built)
      } else {
        while (built.firstChild) children.appendChild(built.firstChild)
      }
    }
  }
  if (children.childElementCount > 0) {
    comment.appendChild(children)
  }

  return comment
}

/**
 * 生成 Lobsters 讨论页的 article 根节点；不是 Lobsters 帖子页或无标题时返回 null。
 */
export function buildLobstersDiscussion(
  doc: Document,
  pageUrl: string,
): HTMLElement | null {
  const story = doc.querySelector<HTMLElement>('li.story, .story_liner')
  const title = extractLobstersTitle(doc)
  if (!story || !title) return null

  const root = doc.createElement('article')
  root.className = 'hn-discussion lobsters-discussion'

  const header = doc.createElement('header')
  header.className = 'hn-story-head'

  const heading = doc.createElement('h1')
  heading.className = 'hn-story-title'
  const titleLink = doc.createElement('a')
  const sourceAnchor = story.querySelector<HTMLAnchorElement>('.details h2.link a, .link a')
  titleLink.href = sourceAnchor?.getAttribute('href') ?? pageUrl
  titleLink.textContent = title
  heading.appendChild(titleLink)
  header.appendChild(heading)

  const score = normalizeSpace(story.querySelector('.voters .upvoter')?.textContent)
  const author = normalizeSpace(story.querySelector('.byline .u-author')?.textContent)
  const timeEl = story.querySelector('.byline time')
  const time = normalizeSpace(timeEl?.textContent || timeEl?.getAttribute('datetime'))
  const domain = normalizeSpace(story.querySelector('.domain')?.textContent)
  const tags = Array.from(story.querySelectorAll('.details:first-of-type .tags a.tag, .tags a.tag'))
    .map((el) => normalizeSpace(el.textContent))
    .filter(Boolean)
    .slice(0, 6)

  const metaParts = [
    score && /^\d+$/.test(score) ? `${score} 分` : '',
    author,
    domain,
    time,
    tags.length > 0 ? tags.map((t) => `#${t}`).join(' ') : '',
  ].filter(Boolean)
  if (metaParts.length > 0) {
    const meta = doc.createElement('p')
    meta.className = 'hn-story-meta'
    meta.textContent = metaParts.join(' · ')
    header.appendChild(meta)
  }

  root.appendChild(header)

  const storyText = doc.querySelector<HTMLElement>('.story_text')
  if (storyText && normalizeSpace(storyText.textContent)) {
    const body = doc.createElement('div')
    body.className = 'hn-story-text'
    body.innerHTML = normalizeTypography(storyText.innerHTML)
    root.appendChild(body)
  }

  const commentListRoot =
    doc.querySelector<HTMLElement>('ol#story_comments') ??
    doc.querySelector<HTMLElement>('ol.comments.comments1') ??
    doc.querySelector<HTMLElement>('ol.comments')
  if (!commentListRoot) return root

  const comments = doc.createElement('div')
  comments.className = 'hn-comments'
  for (const li of Array.from(commentListRoot.children)) {
    if (li.tagName !== 'LI') continue
    const built = buildCommentNode(doc, li, 0)
    if (!built) continue
    if (built.classList.contains('hn-comment')) {
      comments.appendChild(built)
    } else {
      while (built.firstChild) comments.appendChild(built.firstChild)
    }
  }
  if (comments.childElementCount > 0) {
    root.appendChild(comments)
  }

  return root
}
