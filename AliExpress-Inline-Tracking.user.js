// ==UserScript==
// @name         AliExpress - מספר מעקב בהזמנות
// @namespace    https://github.com/HAKOL-MILEMALA
// @version      1.7.4
// @description  העתקת מספרי מעקב והצגת תכולת חבילות רק כשנדרשת
// @author       HAKOL-MILEMALA
// @homepageURL  https://github.com/HAKOL-MILEMALA/AliExpress-Inline-Tracking
// @supportURL   https://github.com/HAKOL-MILEMALA/AliExpress-Inline-Tracking/issues
// @downloadURL  https://raw.githubusercontent.com/HAKOL-MILEMALA/AliExpress-Inline-Tracking/main/AliExpress-Inline-Tracking.user.js
// @updateURL    https://raw.githubusercontent.com/HAKOL-MILEMALA/AliExpress-Inline-Tracking/main/AliExpress-Inline-Tracking.user.js
// @match        https://www.aliexpress.com/p/order/index.html*
// @match        https://he.aliexpress.com/p/order/index.html*
// @match        https://aliexpress.com/p/order/index.html*
// @run-at       document-idle
// @noframes
// @grant        none
// ==/UserScript==

(() => {
    'use strict';

    const PREFIX = '[מעקב AliExpress]';

    const CACHE_PREFIX = 'ae_inline_tracking_v8_';
    const CACHE_TTL = 3 * 24 * 60 * 60 * 1000;

    // זיכרון קצר טווח: תוצאה מלאה נשמרת ל-5 דקות. תוצאה חלקית או שגיאה
    // נשמרות רק כהשהיה קצרה, כדי שרינדור מחדש של כרטיס לא יפעיל שוב
    // iframe כבד מיד, אבל ניסיון חוזר יתאפשר כבר אחרי חצי דקה
    const MEMORY_TTL_FULL = 5 * 60 * 1000;
    const MEMORY_TTL_RETRY = 30 * 1000;

    const MAX_WORKERS = 2;

    const queue = [];
    let running = 0;
    let activePopover = null;

    const inflight = new Map(); // key -> Promise
    const recent = new Map(); // key -> { at, data | error }
    const startOnVisible = new WeakMap();

    const pendingCards = new Set();
    let scanScheduled = false;

    // ==========================================
    // עיצוב
    // ==========================================

    function addStyles() {
        if (document.getElementById('ae-inline-tracking-style')) return;

        const style = document.createElement('style');
        style.id = 'ae-inline-tracking-style';

        style.textContent = `

            .ae-tracking-stack {
                display: flex !important;
                flex-direction: column !important;
                align-items: stretch !important;
                justify-content: flex-start !important;
                gap: 6px !important;
                min-width: 0 !important;
                box-sizing: border-box !important;
                height: auto !important;
                padding: 0 !important;
                margin: 6px 0 0 !important;
                border: 0 !important;
                background: transparent !important;
                box-shadow: none !important;
                cursor: default !important;
            }

            .ae-tracking-stack > .order-item-btn {
                display: flex !important;
                align-items: center !important;
                justify-content: center !important;
                box-sizing: border-box !important;
                width: 100% !important;
                max-width: 100% !important;
                min-width: 0 !important;
                margin: 0 !important;
            }

            .ae-tracking-copy-btn {
                direction: ltr !important;
                unicode-bidi: isolate !important;
                font-family: Arial, sans-serif !important;
                font-size: 12px !important;
                font-weight: 600 !important;
                white-space: nowrap !important;
                overflow: hidden !important;
            }

            .ae-tracking-copy-btn.ae-tracking-copied {
                color: #16834a !important;
                background: #e9f8ef !important;
            }

            .ae-tracking-status {
                display: block;
                text-align: center;
                color: #888;
                font-size: 11px;
                padding: 3px;
            }

            .ae-tracking-popover {
                position: fixed;
                z-index: 2147483000;
                direction: rtl;
                width: 245px;
                max-width: calc(100vw - 20px);
                max-height: min(65vh, 360px);
                overflow-y: auto;
                box-sizing: border-box;
                padding: 9px;
                background: #fff;
                border: 1px solid #e0e5ec;
                border-radius: 9px;
                box-shadow: 0 4px 18px rgba(0,0,0,.16);
                color: #333;
                font-family: Arial, sans-serif;
            }

            .ae-tracking-popover-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 1px 2px 8px;
                margin-bottom: 3px;
                border-bottom: 1px solid #edf0f4;
                font-size: 12px;
                font-weight: 700;
            }

            .ae-tracking-popover-success {
                color: #16834a;
                font-size: 10px;
                font-weight: normal;
            }

            .ae-tracking-popover-close {
                border: 0;
                background: transparent;
                color: #888;
                font-size: 20px;
                line-height: 1;
                cursor: pointer;
                padding: 0 4px;
            }

            .ae-tracking-popover-row {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 2px;
                border-bottom: 1px solid #f0f2f5;
            }

            .ae-tracking-popover-image {
                flex: 0 0 68px;
                width: 68px;
                height: 68px;
                object-fit: contain;
                border-radius: 6px;
                background: #f7f8fa;
            }

            .ae-tracking-popover-info {
                display: flex;
                flex: 1;
                min-width: 0;
                flex-direction: column;
                justify-content: center;
                gap: 9px;
            }

            .ae-tracking-popover-color {
                font-size: 12px;
                font-weight: 600;
                color: #444;
                overflow-wrap: anywhere;
            }

            .ae-tracking-popover-quantity {
                font-size: 12px;
                font-weight: 700;
                color: #777;
                direction: ltr;
                text-align: right;
            }

            .ae-tracking-popover-empty {
                padding: 15px 4px;
                text-align: center;
                color: #888;
                font-size: 11px;
            }
        `;

        document.head.appendChild(style);
    }

    // ==========================================
    // כלי עזר
    // ==========================================

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function unique(values) {
        return [...new Set(values)];
    }

    // ctx.cancelled מאפשר לעצור המתנות כשה-iframe כבר נסגר
    function waitFor(callback, timeout = 10000, ctx = null) {
        return new Promise(resolve => {
            const start = Date.now();

            const timer = setInterval(() => {
                if (ctx?.cancelled) {
                    clearInterval(timer);
                    resolve(null);
                    return;
                }

                let result = null;

                try {
                    result = callback();
                } catch (_) {}

                if (result) {
                    clearInterval(timer);
                    resolve(result);
                    return;
                }

                if (Date.now() - start >= timeout) {
                    clearInterval(timer);
                    resolve(null);
                }
            }, 200);
        });
    }

    // ==========================================
    // ניקוי מטמון קודם
    // ==========================================

    function cleanupCache() {
        const oldPrefixes = [
            'ae_inline_tracking_v1_',
            'ae_inline_tracking_v2_',
            'ae_inline_tracking_v3_',
            'ae_inline_tracking_v4_',
            'ae_inline_tracking_v6_',
            'ae_inline_tracking_v7_'
        ];

        const removeKeys = [];

        try {
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (!key) continue;

                if (oldPrefixes.some(prefix => key.startsWith(prefix))) {
                    removeKeys.push(key);
                    continue;
                }

                if (!key.startsWith(CACHE_PREFIX)) continue;

                try {
                    const data = JSON.parse(localStorage.getItem(key));
                    if (!data || !data.savedAt || Date.now() - data.savedAt > CACHE_TTL) {
                        removeKeys.push(key);
                    }
                } catch (_) {
                    removeKeys.push(key);
                }
            }

            removeKeys.forEach(key => localStorage.removeItem(key));
        } catch (error) {
            console.warn(PREFIX, 'ניקוי המטמון נכשל:', error);
        }
    }

    // ==========================================
    // מטמון
    // ==========================================

    function readCache(orderId) {
        try {
            const raw = localStorage.getItem(CACHE_PREFIX + orderId);
            if (!raw) return null;

            const data = JSON.parse(raw);
            if (
                !data ||
                !Array.isArray(data.packages) ||
                !data.packages.length ||
                !data.savedAt ||
                Date.now() - data.savedAt > CACHE_TTL
            ) {
                return null;
            }

            return data;
        } catch (_) {
            return null;
        }
    }

    // האם הרשומה במטמון מספיקה לפי מספר שורות המוצרים בהזמנה
    function isCacheUsable(cached, orderProductCount) {
        if (!cached) return false;

        // פרטי כל החבילות כבר נטענו
        if (cached.detailsLoaded === true) return true;

        // חבילה אחת: אין מה לפרט
        if (cached.packages.length < 2) return true;

        // כמה חבילות בלי פרטים: מספיק רק אם ממילא לא נדרשת חלונית
        return orderProductCount < 2;
    }

    function saveCache(orderId, packages, detailsLoaded = false) {
        if (!packages.length) return;
        if (packages.some(pkg => !pkg.trackingNumber)) return;
        if (packages.some(pkg => !Array.isArray(pkg.items))) return;

        // לא שומרים פרטי מוצרים חלקיים, כדי שלא נציג מידע חסר בביקור הבא.
        if (detailsLoaded && packages.some(pkg => !pkg.items.length)) return;

        try {
            localStorage.setItem(
                CACHE_PREFIX + orderId,
                JSON.stringify({
                    packages,
                    detailsLoaded: Boolean(detailsLoaded),
                    savedAt: Date.now()
                })
            );
        } catch (error) {
            console.warn(PREFIX, 'שמירת מטמון נכשלה:', error);
        }
    }

    // ==========================================
    // זיהוי פריטים בחבילה
    // ==========================================

    function getProductElements(doc) {
        if (!doc) return [];

        const allWrappers = Array.from(
            doc.querySelectorAll('[class*="package-items-v2--wrap"]')
        );

        // אם AliExpress משאיר את תוכן החבילות הקודמות ב-DOM כשהוא מוסתר,
        // עובדים רק מול אזור החבילה שמוצג כרגע.
        const visibleWrappers = allWrappers.filter(wrapper => {
            try {
                return wrapper.getClientRects().length > 0;
            } catch (_) {
                return false;
            }
        });
        const wrappers = visibleWrappers.length ? visibleWrappers : allWrappers;

        // גיבוי: בחלק מגרסאות העמוד מחלקת ה-wrap משתנה,
        // אבל מחלקת singleItem נשארת זמינה.
        const globalItems = Array.from(
            doc.querySelectorAll('[class*="package-items-v2--singleItem"], [class*="singleItem"]')
        );

        const results = [];
        const addUnique = element => {
            if (element && !results.includes(element)) results.push(element);
        };

        for (const wrapper of wrappers) {
            let elements = Array.from(
                wrapper.querySelectorAll(
                    '[class*="package-items-v2--singleItem"], [class*="singleItem"]'
                )
            );

            // אם קיימות כמה רשימות חבילה ב-DOM, מסננים פריטים מוסתרים.
            const visibleElements = elements.filter(element => {
                try {
                    return element.getClientRects().length > 0;
                } catch (_) {
                    return false;
                }
            });
            if (visibleElements.length) elements = visibleElements;

            // חבילה עם כמה מוצרים: AliExpress משתמש במבנה multipleItem,
            // שבו כל מוצר הוא ילד ישיר עם תמונה וכמות (x3) בלבד
            if (!elements.length) {
                wrapper.querySelectorAll('[class*="multipleItem"]').forEach(group => {
                    Array.from(group.children).forEach(child => {
                        if (child.querySelector('img')) elements.push(child);
                    });
                });
            }

            // מבנה חלופי: שורות מוצר הן ילדים ישירים של ה-wrap.
            if (!elements.length) {
                elements = Array.from(wrapper.children).filter(element => {
                    const hasImage = element.querySelector('img');
                    const hasQuantity = /(?:^|\s)x\s*\d+(?:\s|$)/i.test(element.textContent);
                    return hasImage && hasQuantity;
                });
            }

            // גיבוי נוסף: מאתרים את האב הקרוב ביותר שמכיל גם תמונה וגם כמות.
            if (!elements.length) {
                for (const image of wrapper.querySelectorAll('img')) {
                    let node = image.parentElement;
                    let candidate = null;

                    while (node && node !== wrapper) {
                        const text = node.textContent || '';
                        const hasQuantity = /(?:^|\s)x\s*\d+(?:\s|$)/i.test(text);
                        if (hasQuantity && node.querySelector('img') && text.length < 1800) {
                            candidate = node;
                            break;
                        }
                        node = node.parentElement;
                    }

                    addUnique(candidate);
                }
            }

            elements.forEach(addUnique);
        }

        // אם אין wrap מזוהה, משתמשים בפריטי singleItem שנמצאו בכל המסמך.
        if (!results.length) globalItems.forEach(addUnique);

        // מסירים כפילויות מקוננות: משאירים את האלמנט החיצוני ביותר,
        // כי הוא שורת המוצר השלמה (תת-אלמנטים כמו תמונה או כותרת
        // עלולים לשאת מחלקה שמכילה singleItem, ולפצל מוצר אחד לכמה "פריטים").
        return results.filter(element =>
            !results.some(other => other !== element && other.contains(element))
        );
    }

    // ==========================================
    // חילוץ צבע / וריאציה
    // ==========================================

    function extractColor(text) {
        if (!text) return '';

        const value = text.trim();

        // שדה צבע מפורש
        const match = value.match(
            /(?:Color|Colour|צבע|颜色)\s*[:：]\s*([^;,]+)/i
        );

        if (match) {
            return match[1].trim();
        }

        // גיבוי: Pink, China Mainland
        const parts = value.split(/[;,]/)
            .map(part => part.trim())
            .filter(Boolean);

        const excluded = /^(Ships From|Ships To|Shipping|China Mainland|Mainland China|China|Warehouse|מדינת משלוח)\s*:?/i;

        const candidate = parts.find(part => !excluded.test(part));

        if (!candidate) return '';

        const colonParts = candidate.split(':');

        return colonParts.length > 1
            ? colonParts.slice(1).join(':').trim()
            : candidate;
    }

    // ==========================================
    // חילוץ כמות
    // ==========================================

    function extractQuantity(element) {
        const strong = element.querySelector('strong');

        if (strong) {
            const value = strong.textContent.trim();

            if (value) return value;
        }

        const match = element.textContent.match(
            /(?:^|\s)(x\s*\d+)(?:\s|$)/i
        );

        return match ? match[1].replace(/\s+/g, '') : '';
    }

    // ==========================================
    // חילוץ תמונה
    // ==========================================

    function extractImage(element, doc) {
        const image =
            element.querySelector('[class*="package-items-v2--img"] img') ||
            element.querySelector('img');

        if (!image) return '';

        const src =
            image.getAttribute('src') ||
            image.getAttribute('data-src') ||
            image.getAttribute('data-lazy-src');

        if (!src) return '';

        try {
            return new URL(src, doc.baseURI).href;
        } catch (_) {
            return '';
        }
    }

    // ==========================================
    // חילוץ פרטי חבילה
    // ==========================================

    function extractTrackingNumbers(doc) {
        if (!doc) return [];

        const values = Array.from(
            doc.querySelectorAll('[class*="mailNoValue"]')
        ).map(element => (element.textContent || '').trim().replace(/\s+/g, ''))
            .filter(value => value.length >= 5);

        return unique(values);
    }

    function getCurrentTrackingNumber(doc) {
        if (!doc) return '';

        const elements = Array.from(
            doc.querySelectorAll('[class*="mailNoValue"]')
        );

        // אם AliExpress משאיר חבילות קודמות מוסתרות ב-DOM,
        // נעדיף את מספר המעקב של האלמנט שמוצג כרגע.
        const visible = elements.find(element => {
            try {
                return element.getClientRects().length > 0;
            } catch (_) {
                return false;
            }
        });

        const selected = visible || elements[0];
        return selected
            ? (selected.textContent || '').trim().replace(/\s+/g, '')
            : '';
    }

    function extractPackage(doc, includeItems = true) {
        if (!doc) return null;

        const trackingNumber = getCurrentTrackingNumber(doc);
        if (!trackingNumber) return null;

        if (!includeItems) {
            return { trackingNumber, items: [] };
        }

        const elements = getProductElements(doc);
        const items = elements.map(element => {
            const image = extractImage(element, doc);

            const skuElement =
                element.querySelector('[class*="skuText"]') ||
                element.querySelector('[class*="sku"]') ||
                element.querySelector('[class*="variant"]');

            let sku = skuElement ? skuElement.textContent.trim() : '';

            if (!sku) {
                const descendants = Array.from(element.querySelectorAll('span, div'));
                const candidate = descendants
                    .map(node => node.textContent.trim())
                    .find(text =>
                        text &&
                        text.length < 100 &&
                        /(?:Color|Colour|צבע)\s*[:：]|^[A-Za-z ]+,\s*(?:China|US|CN)/i.test(text)
                    );

                if (candidate) sku = candidate;
            }

            const quantity = extractQuantity(element);
            const titleElement = element.querySelector('[class*="productTitle"]');
            const title = titleElement ? titleElement.textContent.trim() : '';

            return {
                title,
                image,
                sku,
                color: extractColor(sku),
                quantity
            };
        }).filter(item => item.image || item.sku || item.quantity || item.title);

        return { trackingNumber, items };
    }

    // ==========================================
    // לשוניות חבילות
    // ==========================================

    function getPackageTabs(doc) {
        if (!doc) return [];

        return Array.from(
            doc.querySelectorAll(
                '[class*="tab-list-v2--content"] [data-tab-index]'
            )
        );
    }

    function isTabSelected(tab) {
        if (!tab) return false;

        const className = typeof tab.className === 'string' ? tab.className : '';

        return (
            // "selected" כמילה נפרדת או בסוף camelCase, אבל לא "unselected"
            /(?:^|[\s_-])[Ss]elected(?![a-z])|[a-z]Selected/.test(className) ||
            tab.getAttribute('aria-selected') === 'true' ||
            tab.getAttribute('data-selected') === 'true'
        );
    }

    // ==========================================
    // חתימות לזיהוי שינוי תוכן
    // ==========================================

    function itemSignature(item) {
        return [
            item.title,
            item.image,
            item.sku,
            item.quantity
        ].join('|');
    }

    function itemsSignature(pkg) {
        if (!pkg) return '';

        return pkg.items
            .map(itemSignature)
            .join('||');
    }

    function packageSignature(pkg) {
        if (!pkg) return '';

        return [
            pkg.trackingNumber,
            itemsSignature(pkg)
        ].join('###');
    }

    // ==========================================
    // המתנה לתכולת החבילה הראשונה
    // ==========================================

    async function waitForInitialItems(doc, trackingNumber, timeout = 11000, ctx = null) {
        const start = Date.now();
        let lastSignature = '';
        let stableSince = 0;
        let latest = null;

        while (Date.now() - start < timeout && !ctx?.cancelled) {
            const pkg = extractPackage(doc, true);

            if (pkg && pkg.trackingNumber === trackingNumber) {
                latest = pkg;

                if (pkg.items.length) {
                    const signature = packageSignature(pkg);
                    if (signature !== lastSignature) {
                        lastSignature = signature;
                        stableSince = Date.now();
                    }

                    // מחכים גם לטעינה הראשונית וגם לייצוב הרשימה.
                    if (
                        Date.now() - start >= 1700 &&
                        Date.now() - stableSince >= 1200
                    ) {
                        return pkg;
                    }
                }
            }

            await sleep(200);
        }

        return latest || extractPackage(doc, true);
    }

    // ==========================================
    // המתנה לחבילה אחרי מעבר ללשונית
    // מחזיר null אם לא התקבל מידע שונה מהחבילה הקודמת
    // ==========================================

    async function waitForTabPackage(
        doc,
        tabIndex,
        previousPackage,
        includeItems = true,
        timeout = 15000,
        ctx = null
    ) {
        const start = Date.now();
        const previousNumber = previousPackage?.trackingNumber || '';
        const previousItems = itemsSignature(previousPackage);

        let latest = null;
        let numberCandidate = '';
        let numberStableSince = 0;
        let itemCandidate = '';
        let itemStableSince = 0;

        while (Date.now() - start < timeout && !ctx?.cancelled) {
            const elapsed = Date.now() - start;
            const tabs = getPackageTabs(doc);
            const selectedTab = tabs.find(isTabSelected);

            // אם זוהתה לשונית פעילה נמתין שתהיה הנכונה, אבל לא לנצח:
            // אם זיהוי הבחירה לא עובד (או שהסימון שונה), ממשיכים אחרי 3 שניות.
            // הגנה מפני החזרת חבילה ישנה נעשית בנפרד: נדרש שינוי בפועל.
            const selectionReady =
                (selectedTab && selectedTab.dataset.tabIndex === String(tabIndex)) ||
                elapsed >= 3000;

            const numberOnly = extractPackage(doc, false);

            if (selectionReady && numberOnly?.trackingNumber) {
                const number = numberOnly.trackingNumber;

                if (number !== numberCandidate) {
                    numberCandidate = number;
                    numberStableSince = Date.now();
                    itemCandidate = '';
                    itemStableSince = 0;
                }

                const numberStableFor = Date.now() - numberStableSince;
                const numberChanged = number !== previousNumber;

                // במצב העתקת מספרים בלבד לא קוראים בכלל את אזור המוצרים.
                if (!includeItems) {
                    if (numberChanged) {
                        latest = { trackingNumber: number, items: [] };

                        if (numberStableFor >= 500) return latest;
                    }
                } else {
                    const pkg = extractPackage(doc, true);

                    if (pkg?.trackingNumber === number) {
                        const signature = itemsSignature(pkg);
                        const signatureChanged = signature !== previousItems;

                        // בלי שינוי מספר או תוכן זו עדיין החבילה הקודמת:
                        // אסור להחזיר אותה כאילו נסרקה לשונית חדשה.
                        if (numberChanged || signatureChanged) {
                            latest = pkg;

                            if (pkg.items.length) {
                                if (signature !== itemCandidate) {
                                    itemCandidate = signature;
                                    itemStableSince = Date.now();
                                }

                                const itemsStableFor = Date.now() - itemStableSince;

                                // גם אם שני המוצרים דומים, ההשהיה מונעת החזרת
                                // התוכן הישן מיד אחרי הלחיצה.
                                if (
                                    numberStableFor >= 600 &&
                                    itemsStableFor >= 1100 &&
                                    elapsed >= (signatureChanged ? 2200 : 6500)
                                ) {
                                    return pkg;
                                }
                            } else if (
                                numberChanged &&
                                numberStableFor >= 600 &&
                                elapsed >= 11500
                            ) {
                                return pkg;
                            }
                        }
                    }
                }
            }

            await sleep(200);
        }

        // latest נקבע רק אחרי שזוהה שינוי אמיתי, אחרת null
        return latest;
    }

    // ==========================================
    // איחוד חבילות
    // ==========================================

    function mergePackage(packages, incoming) {
        if (!incoming?.trackingNumber) return;

        let existing = packages.find(
            pkg => pkg.trackingNumber === incoming.trackingNumber
        );

        if (!existing) {
            packages.push({
                trackingNumber: incoming.trackingNumber,
                items: [...incoming.items]
            });

            return;
        }

        incoming.items.forEach(item => {
            const key = itemSignature(item);

            if (!existing.items.some(other =>
                itemSignature(other) === key
            )) {
                existing.items.push(item);
            }
        });
    }

    // ==========================================
    // Fetch - שליפת מספרי מעקב בלבד
    // ==========================================

    async function fetchTrackingPage(url) {
        const response = await fetch(url, {
            credentials: 'include',
            cache: 'no-store'
        });

        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const tabs = getPackageTabs(doc);
        const numbers = extractTrackingNumbers(doc);

        return {
            packages: numbers.map(trackingNumber => ({ trackingNumber, items: [] })),
            tabCount: Math.max(tabs.length, numbers.length)
        };
    }

    // ==========================================
    // המתנה להתייצבות רשימת הלשוניות
    // מחכים שהמספר יגיע ל-expected (אם ידוע) ויישאר יציב,
    // כדי לא להסיק "חבילה אחת" כשהרשימה עדיין נטענת
    // ==========================================

    async function waitForStableTabs(doc, expected, ctx, timeout = 9000) {
        const start = Date.now();
        let last = -1;
        let stableSince = Date.now();

        while (Date.now() - start < timeout && !ctx?.cancelled) {
            const count = getPackageTabs(doc).length;

            if (count !== last) {
                last = count;
                stableSince = Date.now();
            }

            if (count >= expected && Date.now() - stableSince >= 1500) {
                return count;
            }

            await sleep(200);
        }

        return getPackageTabs(doc).length;
    }

    // ==========================================
    // iframe - מעבר בלשוניות
    // פרטי מוצרים נקראים רק אם includeItems
    // ==========================================

    function fetchUsingIframe(url, includeItems, expectedTabs = 0) {
        return new Promise((resolve, reject) => {
            const frame = document.createElement('iframe');
            frame.style.cssText = `
                position:fixed;
                left:-10000px;
                top:0;
                width:1280px;
                height:900px;
                opacity:0;
                pointer-events:none;
                border:0;
            `;

            frame.setAttribute('aria-hidden', 'true');
            frame.tabIndex = -1;

            const ctx = { cancelled: false };
            const packages = [];

            let totalTabs = 0;
            let finished = false;
            let timeout = null;

            function finish(error, result) {
                if (finished) return;
                finished = true;
                ctx.cancelled = true;
                clearTimeout(timeout);
                frame.remove();

                if (error) reject(error);
                else resolve(result);
            }

            // הטיימאאוט מחושב מחדש כשמתברר כמה לשוניות יש,
            // ובחריגה מוחזר מה שכבר נאסף במקום לזרוק הכול
            function armTimeout(ms) {
                clearTimeout(timeout);

                timeout = setTimeout(() => {
                    if (packages.length) {
                        finish(null, {
                            packages,
                            tabCount: totalTabs || packages.length,
                            visitedTabs: packages.length,
                            complete: false,
                            detailsLoaded: false
                        });
                    } else {
                        finish(new Error('Iframe timeout'));
                    }
                }, ms);
            }

            armTimeout(25000);

            frame.onerror = () => finish(new Error('Iframe loading failed'));

            frame.onload = async () => {
                try {
                    const doc = frame.contentDocument;
                    if (!doc) throw new Error('Cannot access iframe');

                    // בשלב הראשון קוראים רק את מספר המעקב.
                    const first = await waitFor(
                        () => extractPackage(doc, false),
                        10000,
                        ctx
                    );

                    if (ctx.cancelled) return;
                    if (!first) throw new Error('Tracking number not found');

                    // ממתינים תמיד להתייצבות רשימת הלשוניות, גם כשה-fetch נכשל
                    // ולא סיפק מספר צפוי. אם אחרי ההמתנה חסרות לשוניות שה-fetch
                    // זיהה, totalTabs נשאר גבוה יותר והתוצאה תסומן כלא שלמה
                    await waitForStableTabs(doc, expectedTabs, ctx);

                    if (ctx.cancelled) return;

                    const initialTabs = getPackageTabs(doc);
                    totalTabs = Math.max(initialTabs.length, expectedTabs, 1);

                    const activeTab = initialTabs.find(isTabSelected) || initialTabs[0];
                    const activeIndex = activeTab
                        ? activeTab.dataset.tabIndex
                        : '0';

                    // הזמנה עם חבילה אחת: אין שום צורך לשלוף פרטי מוצרים.
                    if (totalTabs <= 1) {
                        finish(null, {
                            packages: [{ trackingNumber: first.trackingNumber, items: [] }],
                            tabCount: 1,
                            visitedTabs: 1,
                            complete: true,
                            detailsLoaded: false
                        });
                        return;
                    }

                    // תקציב זמן לפי מספר הלשוניות
                    armTimeout(
                        8000 +
                        (includeItems
                            ? 11000 + (totalTabs - 1) * 15000
                            : (totalTabs - 1) * 8000)
                    );

                    let firstPackage = { trackingNumber: first.trackingNumber, items: [] };

                    if (includeItems) {
                        const detailedFirst = await waitForInitialItems(
                            doc,
                            first.trackingNumber,
                            11000,
                            ctx
                        );

                        if (ctx.cancelled) return;
                        if (detailedFirst) firstPackage = detailedFirst;
                    }

                    mergePackage(packages, firstPackage);

                    let visitedTabs = 1;
                    let currentPackage = firstPackage;

                    const tabIndices = initialTabs
                        .map((tab, index) => tab.dataset.tabIndex ?? String(index))
                        .filter(index => String(index) !== String(activeIndex));

                    // עוברים לפי מזהי הלשוניות בפועל, ולא מניחים שהאינדקס מתחיל ב-0.
                    for (const tabIndex of tabIndices) {
                        if (ctx.cancelled) return;

                        const currentTabs = getPackageTabs(doc);
                        const tab = currentTabs.find(
                            element => element.dataset.tabIndex === String(tabIndex)
                        );

                        if (!tab) {
                            console.warn(PREFIX, `לא נמצאה לשונית חבילה ${tabIndex}`);
                            continue;
                        }

                        tab.click();

                        const nextPackage = await waitForTabPackage(
                            doc,
                            tabIndex,
                            currentPackage,
                            includeItems,
                            includeItems ? 15000 : 8000,
                            ctx
                        );

                        if (ctx.cancelled) return;

                        if (!nextPackage?.trackingNumber) {
                            console.warn(PREFIX, `לא התקבל מידע חדש מחבילה ${tabIndex}`);
                            continue;
                        }

                        mergePackage(packages, nextPackage);
                        currentPackage = nextPackage;
                        visitedTabs++;

                        console.info(
                            PREFIX,
                            `חבילה ${tabIndex}:`,
                            nextPackage.trackingNumber,
                            includeItems ? nextPackage.items.length : 'מספר בלבד',
                            includeItems ? 'פריטים' : ''
                        );
                    }

                    // פרטים נחשבים טעונים רק אם עברנו בכל הלשוניות
                    // וקיבלנו לפחות שורת מוצר אחת מכל מספר מעקב ייחודי.
                    const detailsLoaded = Boolean(
                        includeItems &&
                        visitedTabs === totalTabs &&
                        packages.length >= 2 &&
                        packages.every(pkg => pkg.items.length > 0)
                    );

                    finish(null, {
                        packages,
                        tabCount: totalTabs,
                        visitedTabs,
                        complete: visitedTabs === totalTabs,
                        detailsLoaded
                    });
                } catch (error) {
                    finish(error);
                }
            };

            frame.src = url;
            document.body.appendChild(frame);
        });
    }

    // ==========================================
    // איסוף נתוני מעקב
    // ==========================================

    async function getTrackingData(url, orderProductCount) {
        const includeItems = orderProductCount >= 2;
        let initial = { packages: [], tabCount: 0 };

        try {
            initial = await fetchTrackingPage(url);
        } catch (error) {
            console.warn(PREFIX, 'Fetch נכשל:', error);
        }

        // אם כבר נמצאו כמה מספרים ב-HTML ואין צורך בפרטי מוצרים,
        // אין סיבה לפתוח iframe או לעבור בין הלשוניות.
        if (!includeItems && initial.packages.length > 1) {
            return {
                packages: initial.packages,
                tabCount: initial.tabCount,
                visitedTabs: initial.packages.length,
                complete: true,
                detailsLoaded: false
            };
        }

        // רק כשיש לשונית אחת בוודאות, מסתפקים במספר הראשון.
        if (
            initial.packages.length === 1 &&
            initial.tabCount === 1
        ) {
            return {
                packages: initial.packages,
                tabCount: 1,
                visitedTabs: 1,
                complete: true,
                detailsLoaded: false
            };
        }

        // כאשר יש כמה מוצרים וכמה לשוניות, קוראים גם את תכולת כל חבילה.
        // אחרת עוברים בלשוניות רק כדי לאסוף מספרי מעקב.
        try {
            const result = await fetchUsingIframe(url, includeItems, initial.tabCount);

            if (result.packages.length) {
                // לא מאבדים מספרי מעקב שכבר זוהו ב-HTML
                const known = new Set(result.packages.map(pkg => pkg.trackingNumber));
                const missing = initial.packages.filter(
                    pkg => !known.has(pkg.trackingNumber)
                );

                if (missing.length) {
                    return {
                        packages: [
                            ...result.packages,
                            ...missing.map(pkg => ({
                                trackingNumber: pkg.trackingNumber,
                                items: []
                            }))
                        ],
                        tabCount: Math.max(result.tabCount || 0, initial.tabCount),
                        complete: false,
                        detailsLoaded: false
                    };
                }

                return result;
            }
        } catch (error) {
            console.warn(PREFIX, 'שליפה דרך iframe נכשלה:', error);
        }

        // גיבוי: מציגים את מספרי המעקב שהצלחנו למצוא, בלי חלוניות חלקיות.
        if (initial.packages.length) {
            return {
                packages: initial.packages,
                tabCount: initial.tabCount,
                complete: false,
                detailsLoaded: false
            };
        }

        throw new Error('לא נמצאו נתוני מעקב');
    }

    // ==========================================
    // תור בקשות
    // ==========================================

    function enqueue(task) {
        return new Promise((resolve, reject) => {
            queue.push({ task, resolve, reject });
            processQueue();
        });
    }

    function processQueue() {

        while (running < MAX_WORKERS && queue.length) {

            const job = queue.shift();

            running++;

            Promise.resolve()
                .then(job.task)
                .then(job.resolve, job.reject)
                .finally(() => {
                    running--;
                    processQueue();
                });
        }
    }

    // ==========================================
    // טעינת הזמנה: משותפת לכל הכרטיסים של אותה הזמנה
    // ==========================================

    function loadOrder(orderId, url, orderProductCount) {
        const key = `${orderId}:${orderProductCount >= 2 ? 'details' : 'numbers'}`;

        const memory = recent.get(key);

        if (memory && Date.now() - memory.at < memory.ttl) {
            return memory.error
                ? Promise.reject(memory.error)
                : Promise.resolve(memory.data);
        }

        if (inflight.has(key)) {
            return inflight.get(key);
        }

        const promise = enqueue(async () => {
            const data = await getTrackingData(url, orderProductCount);

            const noDetailsNeeded =
                orderProductCount < 2 || data.packages.length < 2;

            const full =
                data.complete &&
                (noDetailsNeeded || data.detailsLoaded === true);

            if (full) {
                saveCache(
                    orderId,
                    data.packages,
                    data.detailsLoaded === true
                );
            }

            return { ...data, full };
        }).then(
            data => {
                recent.set(key, {
                    at: Date.now(),
                    ttl: data.full ? MEMORY_TTL_FULL : MEMORY_TTL_RETRY,
                    data
                });
                return data;
            },
            error => {
                recent.set(key, {
                    at: Date.now(),
                    ttl: MEMORY_TTL_RETRY,
                    error
                });
                throw error;
            }
        ).finally(() => {
            inflight.delete(key);
        });

        inflight.set(key, promise);

        return promise;
    }

    // ==========================================
    // העתקת מספר מעקב
    // ==========================================

    async function copyTrackingNumber(number, button, label) {

        let success = false;

        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(number);
                success = true;
            }
        } catch (_) {}

        if (!success) {
            try {
                const textarea = document.createElement('textarea');

                textarea.value = number;
                textarea.style.position = 'fixed';
                textarea.style.left = '-9999px';

                document.body.appendChild(textarea);
                textarea.select();

                success = document.execCommand('copy');

                textarea.remove();

            } catch (_) {}
        }

        // מניעת התנגשות טיימרים
        if (button._aeCopyTimer) {
            clearTimeout(button._aeCopyTimer);
            button._aeCopyTimer = null;
        }

        if (!success) {
            label.textContent = 'ההעתקה נכשלה';

            button._aeCopyTimer = setTimeout(() => {
                label.textContent = number;
                button._aeCopyTimer = null;
            }, 1500);

            return false;
        }

        label.textContent = 'הועתק ✓';
        button.classList.add('ae-tracking-copied');

        button._aeCopyTimer = setTimeout(() => {
            label.textContent = number;
            button.classList.remove('ae-tracking-copied');
            button._aeCopyTimer = null;
        }, 1000);

        return true;
    }

    // ==========================================
    // ספירת שורות מוצרים בהזמנה
    // ==========================================

    function countOrderProducts(card) {
        if (!card) return 0;

        // בכרטיס הזמנה עם כמה מוצרים יש .order-item-content אחד בלבד,
        // ובתוכו רשימת תמונות (.order-item-content-img) - תמונה לכל מוצר.
        // לכן סופרים תמונות מוצר, ולא את .order-item-content עצמו.
        // כמות x61, למשל, עדיין נספרת כמוצר אחד.
        const images = card.querySelectorAll('.order-item-content-img').length;
        const links = card.querySelectorAll('.order-item-content-img-list a').length;
        const contents = card.querySelectorAll('.order-item-content').length;

        return Math.max(images, links, contents);
    }

    async function waitForStableOrderProductCount(card, timeout = 8000) {
        const start = Date.now();
        let lastCount = -1;
        let stableSince = Date.now();
        let latestCount = 0;

        while (Date.now() - start < timeout) {
            if (!card.isConnected) return latestCount;

            const count = countOrderProducts(card);
            latestCount = count;

            if (count !== lastCount) {
                lastCount = count;
                stableSince = Date.now();
            } else if (count > 0 && Date.now() - stableSince >= 1800) {
                return count;
            }

            await sleep(200);
        }

        return latestCount;
    }

    // ==========================================
    // בדיקה אם יש צורך בחלונית
    // detailsLoaded מוגדר רק כשההזמנה כוללת כמה שורות מוצרים
    // וגם כמה חבילות שפרטיהן נטענו, ולכן הוא עצמו התנאי המרכזי
    // ==========================================

    function shouldShowDetails(packages, detailsLoaded) {
        if (!detailsLoaded) return false;
        if (!Array.isArray(packages) || packages.length < 2) return false;

        const uniquePackages = [];
        const seen = new Set();

        for (const pkg of packages) {
            if (!pkg?.trackingNumber || seen.has(pkg.trackingNumber)) continue;
            seen.add(pkg.trackingNumber);
            uniquePackages.push(pkg);
        }

        if (uniquePackages.length < 2) return false;

        // לא מציגים חלונית חלקית או ריקה עבור אחת החבילות.
        return uniquePackages.every(pkg => Array.isArray(pkg.items) && pkg.items.length > 0);
    }

    // ==========================================
    // סגירת חלונית
    // ==========================================

    function closePopover() {

        if (!activePopover) return;

        const active = activePopover;

        document.removeEventListener(
            'pointerdown',
            active.onPointerDown,
            true
        );

        document.removeEventListener(
            'keydown',
            active.onKeyDown,
            true
        );

        window.removeEventListener('resize', active.onClose);

        window.removeEventListener(
            'scroll',
            active.onScroll,
            true
        );

        active.element.remove();

        active.trigger.setAttribute('aria-expanded', 'false');

        activePopover = null;
    }

    // ==========================================
    // חלונית תכולת חבילה
    // ==========================================

    function openPackagePopover(trigger, pkg, copied) {

        if (activePopover?.trigger === trigger) {
            closePopover();
            return;
        }

        closePopover();

        const popover = document.createElement('div');

        popover.className = 'ae-tracking-popover';

        // כותרת
        const header = document.createElement('div');

        header.className = 'ae-tracking-popover-header';

        const heading = document.createElement('span');

        heading.textContent = 'תכולת החבילה';

        header.appendChild(heading);

        if (copied) {
            const success = document.createElement('span');

            success.className = 'ae-tracking-popover-success';
            success.textContent = 'הועתק ✓';

            header.appendChild(success);
        }

        const close = document.createElement('button');

        close.type = 'button';
        close.className = 'ae-tracking-popover-close';
        close.textContent = '×';

        close.addEventListener('click', closePopover);

        header.appendChild(close);

        popover.appendChild(header);

        // פרטי המוצרים
        if (pkg.items?.length) {

            pkg.items.forEach(item => {

                const row = document.createElement('div');

                row.className = 'ae-tracking-popover-row';

                // תמונה
                if (item.image) {
                    const image = document.createElement('img');

                    image.className = 'ae-tracking-popover-image';
                    image.src = item.image;
                    image.alt = '';
                    image.loading = 'lazy';

                    image.onerror = () => image.remove();

                    row.appendChild(image);
                }

                const info = document.createElement('div');

                info.className = 'ae-tracking-popover-info';

                // צבע
                if (item.color) {
                    const color = document.createElement('div');

                    color.className = 'ae-tracking-popover-color';
                    color.textContent = item.color;

                    info.appendChild(color);
                }

                // כמות
                if (item.quantity) {
                    const quantity = document.createElement('div');

                    quantity.className = 'ae-tracking-popover-quantity';

                    quantity.textContent = item.quantity.replace(
                        /^x/i,
                        '×'
                    );

                    info.appendChild(quantity);
                }

                row.appendChild(info);

                popover.appendChild(row);
            });

        } else {

            const empty = document.createElement('div');

            empty.className = 'ae-tracking-popover-empty';
            empty.textContent = 'פרטי המוצרים לא נטענו בהצלחה';

            popover.appendChild(empty);
        }

        document.body.appendChild(popover);

        // ======================================
        // מיקום החלונית בצד הכפתור
        // ======================================

        popover.style.visibility = 'hidden';

        const rect = trigger.getBoundingClientRect();
        const box = popover.getBoundingClientRect();

        const margin = 10;
        const gap = 8;

        const direction =
            document.documentElement.dir ||
            getComputedStyle(document.body).direction ||
            'rtl';

        const preferRight = direction === 'rtl';

        const rightPosition = rect.right + gap;
        const leftPosition = rect.left - box.width - gap;

        let left;

        if (preferRight) {

            if (rightPosition + box.width <= window.innerWidth - margin) {
                left = rightPosition;
            } else if (leftPosition >= margin) {
                left = leftPosition;
            } else {
                left = Math.max(
                    margin,
                    Math.min(
                        rightPosition,
                        window.innerWidth - box.width - margin
                    )
                );
            }

        } else {

            if (leftPosition >= margin) {
                left = leftPosition;
            } else if (rightPosition + box.width <= window.innerWidth - margin) {
                left = rightPosition;
            } else {
                left = Math.max(
                    margin,
                    Math.min(
                        leftPosition,
                        window.innerWidth - box.width - margin
                    )
                );
            }
        }

        const top = Math.max(
            margin,
            Math.min(
                rect.top,
                window.innerHeight - box.height - margin
            )
        );

        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;

        popover.style.visibility = 'visible';

        // סגירה בלחיצה בחוץ
        const onPointerDown = event => {
            if (
                !popover.contains(event.target) &&
                !trigger.contains(event.target)
            ) {
                closePopover();
            }
        };

        const onKeyDown = event => {
            if (event.key === 'Escape') {
                closePopover();
            }
        };

        const onClose = () => closePopover();

        // סוגרים רק בגלילת העמוד או בגלילה של אלמנט שמכיל את הכפתור.
        // גלילה של קרוסלות, באנרים או החלונית עצמה לא סוגרת אותה
        const onScroll = event => {
            const target = event.target;

            if (popover.contains(target)) return;

            const isPageScroll =
                target === document ||
                target === document.documentElement ||
                target === document.body;

            if (isPageScroll || target.contains?.(trigger)) {
                closePopover();
            }
        };

        activePopover = {
            element: popover,
            trigger,
            onPointerDown,
            onKeyDown,
            onClose,
            onScroll
        };

        trigger.setAttribute('aria-expanded', 'true');

        document.addEventListener(
            'pointerdown',
            onPointerDown,
            true
        );

        document.addEventListener(
            'keydown',
            onKeyDown,
            true
        );

        window.addEventListener('resize', onClose);

        window.addEventListener(
            'scroll',
            onScroll,
            true
        );
    }

    // ==========================================
    // יצירת כפתור מעקב
    // ==========================================

    function createTrackingButton(
        pkg,
        originalLink,
        index,
        showDetails
    ) {

        const button = originalLink.cloneNode(false);

        button.href = '#';

        button.removeAttribute('id');
        button.removeAttribute('target');
        button.removeAttribute('rel');
        button.removeAttribute('data-pl');

        button.classList.add('ae-tracking-copy-btn');

        button.setAttribute('role', 'button');

        button.setAttribute(
            'aria-label',
            `העתק מספר מעקב ${index + 1}`
        );

        button.setAttribute('aria-expanded', 'false');

        button.replaceChildren();

        const label = document.createElement('span');

        label.dir = 'ltr';
        label.textContent = pkg.trackingNumber;

        button.appendChild(label);

        button.title = pkg.trackingNumber;

        button.addEventListener('click', async event => {

            event.preventDefault();
            event.stopPropagation();

            // העתקת המספר
            const copied = await copyTrackingNumber(
                pkg.trackingNumber,
                button,
                label
            );

            // חלונית נפתחת רק בהזמנה מרובת מוצרים וחבילות
            if (showDetails) {
                openPackagePopover(
                    button,
                    pkg,
                    copied
                );
            }
        });

        button.addEventListener('keydown', event => {
            if (event.key === ' ') {
                event.preventDefault();
                button.click();
            }
        });

        return button;
    }

    // ==========================================
    // הצגת כפתורי המעקב
    // ==========================================

    function renderTracking(stack, originalLink, packages, detailsLoaded) {

        stack.querySelectorAll('.ae-tracking-copy-btn')
            .forEach(button => button.remove());

        stack.querySelectorAll('.ae-tracking-status')
            .forEach(status => status.remove());

        const showDetails = shouldShowDetails(packages, detailsLoaded);

        packages.forEach((pkg, index) => {

            const button = createTrackingButton(
                pkg,
                originalLink,
                index,
                showDetails
            );

            stack.appendChild(button);
        });
    }

    function showMessage(container, message) {

        container.querySelectorAll('.ae-tracking-status')
            .forEach(status => status.remove());

        const status = document.createElement('span');

        status.className = 'ae-tracking-status';
        status.textContent = message;

        container.appendChild(status);
    }

    // ==========================================
    // טעינה רק כשהכרטיס קרוב לאזור הנראה
    // ==========================================

    const viewportObserver = 'IntersectionObserver' in window
        ? new IntersectionObserver(entries => {

            for (const entry of entries) {

                if (!entry.isIntersecting) continue;

                viewportObserver.unobserve(entry.target);

                const start = startOnVisible.get(entry.target);

                if (start) {
                    startOnVisible.delete(entry.target);
                    start();
                }
            }

        }, { rootMargin: '600px 0px' })
        : null;

    // ==========================================
    // טיפול בכרטיס הזמנה
    // ==========================================

    function processCard(card) {
        if (!card || !card.isConnected) return;

        const existing = card.querySelector('.ae-tracking-stack');

        if (existing) {
            // ההחלטה על הכרטיס התקבלה לפי מספר מוצרים מסוים. אם AliExpress
            // הוסיף או הסיר מוצרים באיחור, מנקים ומעבדים את הכרטיס מחדש.
            // stack בלי aeCount עדיין בטעינה, או הוצג ממטמון שלא תלוי בספירה
            const decided = existing.dataset.aeCount;

            if (
                decided === undefined ||
                Number(decided) === countOrderProducts(card)
            ) {
                return;
            }

            if (viewportObserver) viewportObserver.unobserve(existing);

            existing.remove();
        }

        // לא מחפשים ולא שולחים בקשות אם אין קישור מעקב.
        const trackingLink = card.querySelector(
            'a[href*="/p/tracking/index.html"]'
        );
        if (!trackingLink) return;

        let url;
        let orderId;
        try {
            url = new URL(trackingLink.href);
            orderId = url.searchParams.get('tradeOrderId');
        } catch (_) {
            return;
        }
        if (!orderId) return;

        if (!trackingLink.parentElement) return;

        // מוסיפים אלמנט חדש אחרי הקישור המקורי בלי להזיז את הקישור,
        // כדי לא להפריע לרינדור מחדש של האתר
        const stack = document.createElement('div');
        stack.className = 'order-item-btn ae-tracking-stack';
        trackingLink.insertAdjacentElement('afterend', stack);

        // מטמון שאינו תלוי במספר שורות המוצרים מוצג מיד,
        // בלי להמתין להתייצבות הכרטיס ובלי לתפוס מקום בתור
        const early = readCache(orderId);

        if (
            early &&
            (early.detailsLoaded === true || early.packages.length < 2)
        ) {
            renderTracking(
                stack,
                trackingLink,
                early.packages,
                early.detailsLoaded === true
            );
            return;
        }

        showMessage(stack, 'טוען מספר מעקב...');

        const start = async () => {

            if (!stack.isConnected) return;

            try {
                // לפעמים AliExpress מציג את הקישור לפני שסיים לטעון
                // את כל שורות המוצרים. ממתינים שהמספר יתייצב לפני ההחלטה.
                const orderProductCount = await waitForStableOrderProductCount(card);

                if (!stack.isConnected) return;

                stack.dataset.aeCount = String(orderProductCount);

                const cached = readCache(orderId);

                if (isCacheUsable(cached, orderProductCount)) {
                    renderTracking(
                        stack,
                        trackingLink,
                        cached.packages,
                        cached.detailsLoaded === true
                    );
                    return;
                }

                const data = await loadOrder(orderId, url.href, orderProductCount);

                if (!stack.isConnected) return;

                renderTracking(
                    stack,
                    trackingLink,
                    data.packages,
                    data.detailsLoaded === true
                );

                console.info(
                    PREFIX,
                    'הושלמה שליפה:',
                    orderId,
                    'שורות מוצרים:', orderProductCount,
                    'מספרי מעקב:', data.packages.length,
                    'פרטי חבילות נטענו:', data.detailsLoaded === true,
                    data.packages
                );
            } catch (error) {
                if (stack.isConnected) {
                    showMessage(stack, 'מספר המעקב עדיין לא זמין');
                }

                console.info(PREFIX, 'שליפה נכשלה:', orderId, error);
            }
        };

        if (viewportObserver) {
            startOnVisible.set(stack, start);
            viewportObserver.observe(stack);
        } else {
            start();
        }
    }

    // ==========================================
    // סריקה ממוקדת
    // ==========================================

    function scanOrders() {

        document.querySelectorAll('.order-item')
            .forEach(processCard);
    }

    function collectCards(node) {

        if (!node || node.nodeType !== Node.ELEMENT_NODE) return;

        const element = node;

        // מתעלמים משינויים שהסקריפט עצמו יצר
        if (
            element.closest('.ae-tracking-stack') ||
            element.closest('.ae-tracking-popover')
        ) {
            return;
        }

        const closest = element.closest('.order-item');

        if (closest) {
            pendingCards.add(closest);
        }

        if (element.matches('.order-item')) {
            pendingCards.add(element);
        }

        element.querySelectorAll('.order-item')
            .forEach(card => pendingCards.add(card));
    }

    function scheduleScan() {

        if (scanScheduled) return;

        scanScheduled = true;

        requestAnimationFrame(() => {

            scanScheduled = false;

            const cards = [...pendingCards];

            pendingCards.clear();

            cards.forEach(processCard);
        });
    }

    // ==========================================
    // הפעלה
    // ==========================================

    function init() {

        if (!document.body) return;

        addStyles();

        cleanupCache();

        // סריקה ראשונית
        scanOrders();

        // מעקב אחרי כרטיסים חדשים בלבד
        const observer = new MutationObserver(records => {

            for (const record of records) {

                record.addedNodes.forEach(node => {
                    collectCards(node);
                });
            }

            if (pendingCards.size) {
                scheduleScan();
            }
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true
        });

        console.info(PREFIX, 'גרסה 1.7.4 הופעלה בהצלחה');
    }

    init();

})();