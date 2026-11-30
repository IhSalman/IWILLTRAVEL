/** Minimal user-agent parsing for analytics: good enough for top-N tables. */

const BOT_RE =
    /bot|crawl|spider|slurp|bingpreview|mediapartners|facebookexternalhit|embedly|quora link|outbrain|pinterest|vkshare|w3c_validator|whatsapp|telegrambot|discordbot|slackbot|skypeuripreview|redditbot|applebot|yandex|baidu|duckduck|semrush|ahrefs|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|anthropic|perplexity|ccbot|headless|phantomjs|puppeteer|playwright|selenium|lighthouse|pagespeed|chrome-lighthouse|curl|wget|python-requests|python-urllib|axios|node-fetch|go-http-client|java\/|okhttp|libwww|httpclient|scrapy|uptime|pingdom|statuscake|monitor|vercel-screenshot|vercel-favicon/i;

export function isBot(ua: string | null | undefined): boolean {
    if (!ua || ua.length < 10) return true;
    return BOT_RE.test(ua);
}

export interface ParsedUA {
    browser: string;
    os: string;
    device: 'mobile' | 'tablet' | 'desktop';
}

export function parseUA(ua: string): ParsedUA {
    let browser = 'Other';
    if (/edg(e|a|ios)?\//i.test(ua)) browser = 'Edge';
    else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
    else if (/samsungbrowser/i.test(ua)) browser = 'Samsung Internet';
    else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
    else if (/crios|chrome|chromium/i.test(ua)) browser = 'Chrome';
    else if (/safari/i.test(ua)) browser = 'Safari';

    let os = 'Other';
    if (/windows nt/i.test(ua)) os = 'Windows';
    else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
    else if (/android/i.test(ua)) os = 'Android';
    else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
    else if (/cros/i.test(ua)) os = 'ChromeOS';
    else if (/linux/i.test(ua)) os = 'Linux';

    let device: ParsedUA['device'] = 'desktop';
    if (/ipad|tablet|(android(?!.*mobile))/i.test(ua)) device = 'tablet';
    else if (/mobi|iphone|ipod|android/i.test(ua)) device = 'mobile';

    return { browser, os, device };
}
