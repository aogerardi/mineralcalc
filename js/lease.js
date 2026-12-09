/* Lease Analyzer rules: text normalization, term extraction and clause review.
 * Pattern matching, not comprehension — every finding carries the text it
 * matched so a reader can check it. Pure functions; no DOM, no network.
 * Runs in the browser and under node --test. */
(function (root) {
  'use strict';

  const titleCase = s => String(s || '').charAt(0) + String(s || '').slice(1).toLowerCase();

  const NUM_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50,
    sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };
  const FRACTION_WORDS = {
    'one-eighth': 0.125, 'one eighth': 0.125, 'eighth': 0.125,
    'three-sixteenths': 0.1875, 'three sixteenths': 0.1875,
    'one-sixth': 1 / 6, 'one sixth': 1 / 6,
    'one-fifth': 0.2, 'one fifth': 0.2,
    'three-sixteenth': 0.1875,
    'one-fourth': 0.25, 'one fourth': 0.25, 'one-quarter': 0.25, 'one quarter': 0.25,
    'three-eighths': 0.375, 'three eighths': 0.375,
    'one-half': 0.5, 'one half': 0.5,
    'twelve and one-half percent': 0.125, 'eighteen and three-fourths percent': 0.1875,
  };

  function normalizeLeaseText(raw) {
    return raw
      .replace(/ /g, ' ')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/-\s*\n\s*/g, '')     // de-hyphenate across line breaks
      .replace(/\s+/g, ' ')
      // Leases spell a number then repeat it in parentheses — "sixty (60) days",
      // "one hundred eighty (180) days". Collapsing to the digits makes every
      // downstream pattern simpler. Only number words are consumed, so "term of
      // two (2) years" keeps its "term of"; money and fractions ("$50.00", "1/4")
      // are untouched because their parenthetical isn't a bare integer.
      // A leading "and" alone must not qualify, or numbered sub-item lists
      // ("shall (1) pay ... and (2) furnish ...") get mangled.
      .replace(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)(?:[-\s]+(?:and|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand))*[-\s]*\(\s*(\d{1,4})\s*\)/gi, '$1')
      .trim();
  }

  function snippet(text, index, len = 190) {
    const start = Math.max(0, index - 60);
    const s = text.slice(start, start + len).trim();
    return (start > 0 ? '…' : '') + s + (start + len < text.length ? '…' : '');
  }

  function findFirst(text, patterns) {
    for (const re of patterns) {
      re.lastIndex = 0;
      const m = re.exec(text);
      if (m) return m;
    }
    return null;
  }

  /* --- extraction --- */
  function extractLeaseTerms(text) {
    const lower = text.toLowerCase();
    const out = {};

    // Royalty: scan the WHOLE document and collect every candidate. A printed
    // form often recites 1/8 while a typed addendum raises it — first-match-wins
    // would report the number the parties negotiated away from.
    const royCandidates = [];
    const addCand = (val, src, index) => {
      if (!(val > 0 && val <= 0.5)) return;
      // Ignore interest rates, which sit next to "royalty" in late-payment clauses.
      // Only the candidate's own sentence counts — a 140-character window reached
      // into the NEXT sentence and threw away a real royalty followed by an
      // interest clause.
      const start = text.lastIndexOf('.', index) + 1;
      const endDot = text.slice(index + String(src).length).search(/\.(?:\s|$)/);
      const end = endDot < 0 ? text.length : index + String(src).length + endDot;
      if (/interest|per\s+annum|late|past\s+due/i.test(text.slice(start, end))) return;
      royCandidates.push({ value: val, src: String(src).trim(), index });
    };

    // Numbered-paragraph leases head the clause "3. Royalty." — that period would
    // stop every [^.] window before the fraction. Swap it for a colon in a
    // same-length copy so indexes still line up with the original text.
    const scan = text.replace(/(\b\d{1,2}\s*\.\s*royalt\w*\s*)\./gi, '$1:');
    let rm;
    const fracRe = /royalt\w*[^.]{0,140}?(\d{1,2})\s*\/\s*(\d{1,3})|(\d{1,2})\s*\/\s*(\d{1,3})[^.]{0,60}?royalt/gi;
    while ((rm = fracRe.exec(scan)) !== null) {
      const n = rm[1] || rm[3], d = rm[2] || rm[4];
      addCand(parseInt(n, 10) / parseInt(d, 10), rm[0], rm.index);
    }
    const pctRe = /royalt\w*[^.]{0,140}?(\d{1,2}(?:\.\d+)?)\s*(?:percent|%)|(\d{1,2}(?:\.\d+)?)\s*(?:percent|%)[^.]{0,60}?royalt/gi;
    while ((rm = pctRe.exec(scan)) !== null) {
      addCand(parseFloat(rm[1] || rm[2]) / 100, rm[0], rm.index);
    }
    // Longest phrases first so "three-sixteenths" wins over a bare "sixteenth"
    const fracWords = Object.entries(FRACTION_WORDS).sort((a, b) => b[0].length - a[0].length);
    for (const [word, val] of fracWords) {
      const w = word.replace(/[-\s]/g, '[-\\s]');
      const re = new RegExp('royalt\\w*[^.]{0,90}?' + w + '|' + w + '[^.]{0,90}?royalt', 'gi');
      while ((rm = re.exec(scan)) !== null) addCand(val, rm[0], rm.index);
    }
    // Royalty-shaped phrases that never say "royalty" nearby. The Producers 88
    // form reads "the equal one-eighth (1/8) part of all oil produced and saved"
    // and "one-eighth of the market value at the well"; short forms read "Lessee
    // shall pay Lessor one-eighth of the proceeds". A fraction OF the oil, gas,
    // market value or proceeds is a royalty; a fraction of "the minerals" (an
    // ownership recital) is deliberately not matched.
    const SHARE_OF = '\\s*(?:\\(\\s*\\d{1,2}\\s*\\/\\s*\\d{1,3}\\s*\\))?\\s*(?:part\\s+)?of\\s+(?:all\\s+)?(?:the\\s+|such\\s+)?' +
                     '(?:oil|gas|market\\s+value|gross\\s+proceeds|net\\s+proceeds|proceeds|amount\\s+realized|production)\\b';
    const shareDigits = new RegExp('(?<![\\d/])(\\d{1,2})\\s*\\/\\s*(\\d{1,3})\\s*\\)?' + SHARE_OF.replace('\\s*(?:\\(\\s*\\d{1,2}\\s*\\/\\s*\\d{1,3}\\s*\\))?', ''), 'gi');
    // An ownership recital ("Lessor owns an undivided 1/2 of the oil and gas") is
    // not a royalty — skip shares preceded by ownership language
    const isOwnership = i => /undivided|\bowns?\b|\bowned\b|interest\s+in|mineral\s+interest/i.test(scan.slice(Math.max(0, i - 60), i));
    while ((rm = shareDigits.exec(scan)) !== null) {
      if (!isOwnership(rm.index)) addCand(parseInt(rm[1], 10) / parseInt(rm[2], 10), rm[0], rm.index);
    }
    for (const [word, val] of fracWords) {
      const w = word.replace(/[-\s]/g, '[-\\s]');
      const re = new RegExp('\\b' + w + SHARE_OF, 'gi');
      while ((rm = re.exec(scan)) !== null) if (!isOwnership(rm.index)) addCand(val, rm[0], rm.index);
    }

    const distinct = [...new Set(royCandidates.map(c => c.value.toFixed(6)))];
    if (royCandidates.length === 0) {
      out.royalty = null;
    } else if (distinct.length === 1) {
      out.royalty = { value: royCandidates[0].value, src: royCandidates[0].src };
    } else {
      // Several different rates appear — often oil vs gas, or form vs addendum.
      // Report the highest but flag the ambiguity rather than auto-applying.
      const best = royCandidates.reduce((a, b) => (b.value > a.value ? b : a));
      out.royalty = {
        value: best.value, src: best.src, ambiguous: true,
        alternatives: distinct.map(d => parseFloat(d)).sort((a, b) => a - b),
      };
    }

    // Primary term
    let term = null, termSrc = '';
    let m = /(?:primary\s+term|term\s+of)[^.]{0,80}?(\w+|\d{1,2})\s*\(?\s*(\d{1,2})?\s*\)?\s*years?/i.exec(text)
     || /for\s+a\s+term\s+of\s+([a-z]+|\d{1,2})\s*\(?\s*(\d{1,2})?\s*\)?\s*years?/i.exec(text)
     // Abbreviated forms and memoranda of lease: "Term: three (3) years."
     || /\bterm\s*:\s*([a-z]+|\d{1,2})\s*\(?\s*(\d{1,2})?\s*\)?\s*years?/i.exec(text)
     || /\b(\w+)\s*\(\s*(\d{1,2})\s*\)\s*years?\s+from\s+(?:this|the)\s+date/i.exec(text);
    if (m) {
      const n = m[2] ? parseInt(m[2], 10) : (parseInt(m[1], 10) || NUM_WORDS[String(m[1]).toLowerCase()]);
      if (n >= 1 && n <= 25) { term = n; termSrc = m[0].trim(); }
    }
    out.term = term === null ? null : { value: term, src: termSrc };

    // Leased acreage. NOTE: this is the acreage of the leased tract, which is NOT
    // the spacing-unit size the royalty decimal divides by — a lease can cover 160
    // acres inside a 640-acre unit. Collected for display only, never auto-applied.
    const acreHits = [];
    // [\s_.]* absorbs the fill characters printed forms use around blanks —
    // recorded leases read "containing _120.00_ acres, more or less"
    const acreRes = [
      /(\d{1,4}(?:,\d{3})*(?:\.\d+)?)[\s_.]*(?:gross\s+)?acres,?\s*more\s+or\s+less/gi,
      /containing[\s_.]*(\d{1,4}(?:,\d{3})*(?:\.\d+)?)[\s_.]*acres/gi,
      /(\d{1,4}(?:,\d{3})*(?:\.\d+)?)[\s_.]*acres\s*(?:in|of)\s+the\s+aggregate/gi,
    ];
    for (const re of acreRes) {
      let am;
      while ((am = re.exec(text)) !== null) {
        const v = parseFloat(am[1].replace(/,/g, ''));
        if (v > 0 && v <= 20000 && !acreHits.some(h => h.value === v)) {
          acreHits.push({ value: v, src: am[0].trim() });
        }
      }
    }
    out.acres = acreHits.length
      ? { value: acreHits[0].value, src: acreHits[0].src,
          all: acreHits.map(h => h.value), multi: acreHits.length > 1 }
      : null;

    // Legal description (Section-Township-Range)
    m = /section\s+(\d{1,2})\s*,?\s*township\s+(\d{1,3})\s*([nsNS])\w*\s*,?\s*range\s+(\d{1,3})\s*([ewEW])/i.exec(text)
     || /\bsec\w*\.?\s*(\d{1,2})\s*[-,]\s*t\w*\.?\s*(\d{1,3})\s*([nsNS])\s*[-,]\s*r\w*\.?\s*(\d{1,3})\s*([ewEW])/i.exec(text);
    out.legal = m ? {
      value: `Section ${m[1]}, T${m[2]}${m[3].toUpperCase()}, R${m[4]}${m[5].toUpperCase()}`,
      src: m[0].trim(),
      str: `${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}${m[3].toUpperCase()}-${String(m[4]).padStart(2, '0')}${m[5].toUpperCase()}`,
    } : null;

    // County / state
    // The state is matched against a fixed list — an open-ended capture ran past
    // the name into the following word ("OKLAHOMA described as follows")
    const ST = '(Oklahoma|Texas|Kansas|New Mexico|North Dakota|South Dakota|Colorado|Wyoming|Louisiana|Arkansas|Montana|Utah|West Virginia|Pennsylvania|Ohio|Michigan|Mississippi|Alabama|California|Nebraska|Illinois|Indiana|Kentucky|Tennessee|Nevada|Alaska)';
    m = new RegExp('county\\s+of\\s+([A-Za-z][A-Za-z ]{2,22}?),?\\s+state\\s+of\\s+' + ST + '\\b', 'i').exec(text)
     || new RegExp('\\b([A-Za-z][A-Za-z]{2,18})\\s+county,?\\s+(?:state\\s+of\\s+)?' + ST + '\\b', 'i').exec(text);
    out.county = m
      ? { value: titleCase(m[1].trim()) + ' County, ' + titleCase(m[2].trim()), src: m[0].trim() }
      : null;

    // Bonus / delay rental / shut-in amounts
    m = /shut[- ]?in[^.]{0,120}?\$\s?([\d,]+(?:\.\d{2})?)/i.exec(text)
     || /\$\s?([\d,]+(?:\.\d{2})?)[^.]{0,80}?shut[- ]?in/i.exec(text);
    out.shutIn = m ? { value: '$' + m[1], src: m[0].trim() } : null;

    // Effective date
    m = /(?:dated|effective|entered\s+into|made)\s+(?:and\s+entered\s+into\s+)?(?:as\s+of\s+)?(?:this\s+)?(\d{1,2}(?:st|nd|rd|th)?\s+day\s+of\s+[A-Z][a-z]+,?\s+\d{4})/i.exec(text)
     || /(?:dated|effective)\s+(?:as\s+of\s+)?([A-Z][a-z]+\s+\d{1,2},?\s+\d{4})/i.exec(text)
     || /(?:dated|effective)\s+(?:as\s+of\s+)?(\d{1,2}\/\d{1,2}\/\d{2,4})/i.exec(text)
     || /(\d{1,2}(?:st|nd|rd|th)\s+day\s+of\s+[A-Z][a-z]+,?\s+\d{4})/i.exec(text);
    out.date = m ? { value: m[1].replace(/\s+/g, ' ').trim(), src: m[0].trim() } : null;

    return out;
  }

  /* --- clause rules ---
     Each rule reports how the provision cuts for the mineral owner, plus the ask
     to take to a landman or attorney. `verdict`: good | warn | bad | info */
  const LEASE_RULES = [
    {
      id: 'deductions',
      title: 'Post-production cost deductions',
      test(text) {
        // Only POST-production costs matter. An operator bears drilling and
        // operating costs by default everywhere, so "free of costs of drilling"
        // is worthless boilerplate — and the Producers 88 form's "free of cost to
        // lessor" describes oil delivered in kind at the wellhead, not deductions.
        const POST_PROD = /(?:post[- ]?production|gathering|compress\w*|dehydrat\w*|process\w*|treat\w*|transport\w*|market\w*|downstream|point\s+of\s+sale|residue)/i;
        const IN_KIND =/(?:deliver\w*|pipe\s?line|into\s+the\s+pipe|at\s+the\s+wells?\b|in\s+kind)/i;

        // [\w\s-]{0,48}? lets qualifiers sit between: "free of all POST-PRODUCTION costs"
        // Two tiers of evidence. "Deduction" in a lease is specifically about
        // netting from the owner's share, so that wording stands on its own —
        // recorded riders title it "No Deductions" with no cost list at all.
        // Generic "free of costs" wording is ambiguous and has to be tied to the
        // royalty AND to downstream costs, or it is drilling-cost boilerplate or
        // the Producers 88 in-kind delivery phrase.
        const explicitNoDeduction = [
          /\bno\s+deductions?\b[^.]{0,220}/gi,
          /(?:shall\s+be\s+)?without\s+(?:any\s+)?deductions?\b[^.]{0,220}/gi,
          /no\s+[\w\s-]{0,32}?(?:costs?|deductions?|expenses?)\s+of\s+any\s+kind\s+shall\s+be\s+(?:charged|deducted)[^.]{0,200}/gi,
        ];
        // Stop at clause boundaries too — a greedy run to the next period swept in
        // "market value" from the following clause and made Producers 88's
        // "free of cost to lessor" look like post-production protection
        const costFreePhrasing = [
          /free\s+(?:and\s+clear\s+)?of\s+(?:any\s+|all\s+)?[\w\s-]{0,48}?(?:costs?|expenses?|deductions?)[^.;]{0,120}/gi,
          /without\s+(?:any\s+)?deductions?\s+(?:of|for)\s+(?:any\s+)?[\w\s-]{0,48}?(?:costs?|expenses?)[^.;]{0,120}/gi,
          /shall\s+not\s+(?:be\s+)?(?:charged|bear)\s+(?:with\s+)?(?:any\s+)?[\w\s-]{0,32}?costs?[^.;]{0,120}/gi,
        ];
        let costFree = null;
        for (const re of explicitNoDeduction) {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(text)) !== null) {
            const around = text.slice(Math.max(0, m.index - 300), m.index + m[0].length + 300);
            if (!/royalt|proceeds|lessor/i.test(around)) continue;
            costFree = m;
            break;
          }
          if (costFree) break;
        }
        if (!costFree) for (const re of costFreePhrasing) {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(text)) !== null) {
            const around = text.slice(Math.max(0, m.index - 140), m.index + m[0].length + 140);
            const before = text.slice(Math.max(0, m.index - 120), m.index);
            if (!/royalt/i.test(around)) continue;
            // The downstream costs must be named in the clause itself. Reading a
            // wider window let an unrelated "market value at the wellhead" nearby
            // vouch for a phrase that protects nothing.
            if (!POST_PROD.test(m[0])) continue;
            if (IN_KIND.test(m[0]) || IN_KIND.test(before)) continue;
            costFree = m;
            break;
          }
          if (costFree) break;
        }

        const bearsCost = findFirst(text, [
          // \b on "less" — unanchored it matched inside Lessor, Lessee and unless,
          // which graded the best cost-free clauses as costing the owner money
          /(?:\bless\b|after\s+deduct\w*|bear\w*\s+its\s+proportionate\s+share\s+of)[^.]{0,120}?(?:gathering|compress\w*|dehydrat\w*|process\w*|treat\w*|transport\w*|marketing)/i,
          /royalt\w*[^.]{0,160}?(?:shall\s+bear|proportionate\s+share)[^.]{0,80}?costs?/i,
        ]);
        const atWellhead = findFirst(text, [
          /(?:market\s+value|proceeds?|price)\s+(?:of\s+(?:such\s+)?(?:oil|gas|production)\s+)?at\s+the\s+(?:well|wellhead|mouth\s+of\s+the\s+well)/i,
          /\bat\s+the\s+wellhead\b/i,
        ]);
        // Riders put the override at the head of a long sentence — "It is agreed
        // that, notwithstanding any language herein to the contrary, all proceeds
        // … shall be without deduction" — so look well back, not just 90 chars
        const overriding = costFree && /notwithstanding|anything\s+(?:herein\s+)?to\s+the\s+contrary|regardless\s+of/i
          .test(text.slice(Math.max(0, costFree.index - 320), costFree.index + costFree[0].length + 120));

        // A recorded lease is usually a printed form plus a typed exhibit, and the
        // two routinely disagree. Reporting only the form would bury a rider that
        // was negotiated precisely to override it.
        if (bearsCost && costFree) {
          return { verdict: 'warn', match: costFree,
            body: 'Your lease contains <em>both</em> deduction language and no-deduction language — typically a printed form that permits post-production deductions plus a typed exhibit or rider that forbids them. ' +
                  (overriding
                    ? 'The no-deduction language is written to override the rest of the lease ("notwithstanding anything to the contrary"), which is how it is normally made to control.'
                    : 'Neither appears to be written as expressly overriding the other, which is what makes this the most litigated provision in oil and gas leases.') +
                  ' Riders of this kind also often carry a carve-back letting the operator charge costs that genuinely enhance the value of an already-marketable product — read the sentence to the end.',
            ask: 'Confirm with an attorney which provision controls and whether the carve-back swallows the protection. If you are still negotiating, ask for a flat "no deductions of any kind" with no enhancement exception.' };
        }
        if (bearsCost) {
          return { verdict: 'bad', match: bearsCost,
            body: 'Your lease appears to let the operator deduct post-production costs — gathering, compression, dehydration, processing, or transportation — before computing your royalty. In practice this reduces royalty checks by roughly 5–25%, and on gas-weighted wells it can be more.',
            ask: 'Ask for a "cost-free royalty" clause stating that royalty is free of all post-production costs. Model the impact by turning on <strong>Post-Production Deductions</strong> in the calculator.' };
        }
        if (costFree && atWellhead && !overriding) {
          return { verdict: 'warn', match: costFree,
            body: 'Your lease contains cost-free royalty language, but it also values royalty "at the well" or "at the wellhead" somewhere in the document. These pull in opposite directions: wellhead valuation is the mechanism that lets an operator net out downstream costs, while cost-free language forbids it. Which controls depends on your state\'s case law and on whether the cost-free sentence is written to override the rest of the lease.',
            ask: 'Have an attorney resolve the conflict before signing. The clean fix is to value royalty on <strong>gross proceeds at the point of sale</strong> and to preface the cost-free sentence with "notwithstanding anything to the contrary herein."' };
        }
        if (costFree) {
          return { verdict: 'good', match: costFree,
            body: 'Your lease appears to make the royalty cost-free as to post-production costs — the operator should not be able to subtract gathering, compression, processing, or transportation before calculating your share. That protection is typically worth 5–25% of every check.',
            ask: 'Confirm the language covers <strong>gas as well as oil</strong> (gas is where these costs bite), and that no other provision values royalty at the wellhead.' };
        }
        if (atWellhead) {
          return { verdict: 'warn', match: atWellhead,
            body: 'Your lease values royalty "at the well" or "at the wellhead" and the analyzer found no cost-free language tied to your royalty. Under the case law of several producing states, wellhead valuation is what permits an operator to net out downstream costs — so this phrasing alone often allows deductions even with no explicit deduction clause.',
            ask: 'Ask to value royalty on <strong>gross proceeds received by the lessee at the point of sale</strong>, and add an express "free of all post-production costs" sentence.' };
        }
        return { verdict: 'warn', match: null,
          body: 'The analyzer did not find either cost-free royalty language or an explicit deduction clause. Silence is not protection — in most producing states, a lease that says nothing about post-production costs is interpreted to allow at least some deductions.',
          ask: 'Ask for an express <strong>cost-free royalty</strong> clause so this is not left to the default rule in your state.' };
      },
    },
    {
      id: 'pugh',
      title: 'Pugh clause (releasing undeveloped acreage and depths)',
      test(text) {
        const horiz = findFirst(text, [
          /pugh\s+clause/i,
          /(?:acreage|lands?)\s+not\s+(?:included\s+in|allocated\s+to|within)\s+(?:a\s+)?(?:producing|drilling|spacing)\s+unit[^.]{0,160}?(?:terminate|release|revert)/i,
          /this\s+lease\s+shall\s+terminate\s+as\s+to\s+(?:all\s+)?(?:lands?|acreage)\s+not\s+(?:then\s+)?(?:included|situated)\s+within/i,
        ]);
        const depth = findFirst(text, [
          /(?:depths?|formations?|horizons?)\s+(?:below|deeper\s+than|other\s+than)[^.]{0,140}?(?:terminate|release|revert)/i,
          // …and the same idea drafted in the opposite order
          /(?:terminate|release|revert)[^.]{0,160}?(?:all\s+)?(?:depths?|formations?|horizons?)[^.]{0,100}?(?:below|beneath|deeper\s+than)/i,
          /vertical\s+pugh/i,
          /release[^.]{0,100}?all\s+(?:depths|formations)\s+below\s+the\s+deepest/i,
        ]);
        if (horiz && depth) {
          return { verdict: 'good', match: horiz,
            body: 'Your lease appears to contain both a horizontal Pugh clause (acreage outside a producing unit falls away at the end of the primary term) and a depth/vertical severance (formations the operator never developed are released). Together these stop one shallow well from holding your entire mineral position forever.',
            ask: 'Nothing to fix. Confirm the release is automatic and does not require you to send written notice.' };
        }
        if (horiz) {
          return { verdict: 'warn', match: horiz,
            body: 'Your lease appears to contain a horizontal Pugh clause — undeveloped acreage outside a producing unit is released — but no depth severance. A single well can therefore hold every formation under your unit acreage, including deeper zones the operator has no plan to drill.',
            ask: 'Ask to add a <strong>depth (vertical) Pugh clause</strong> releasing all formations below the deepest producing interval at the end of the primary term.' };
        }
        if (depth) {
          return { verdict: 'warn', match: depth,
            body: 'Your lease appears to release deeper formations but the analyzer found no horizontal Pugh clause. Without one, production from a single unit can hold all of your leased acreage, including tracts that are never drilled.',
            ask: 'Ask for a <strong>horizontal Pugh clause</strong> so acreage outside a producing spacing unit is released at the end of the primary term.' };
        }
        return { verdict: 'bad', match: null,
          body: 'The analyzer found no Pugh clause of either kind. Without one, a single producing well can hold your entire leased acreage — every tract and every depth — for as long as it produces, potentially for decades, at the royalty rate in this lease.',
          ask: 'Ask for both a <strong>horizontal Pugh clause</strong> (releases acreage outside the producing unit) and a <strong>depth Pugh clause</strong> (releases undeveloped formations). This is one of the highest-value asks in any lease negotiation.' };
      },
    },
    {
      id: 'pooling',
      title: 'Pooling authority',
      test(text) {
        const pooling = findFirst(text, [
          /(?:right|power|authority|option)[^.]{0,40}?to\s+pool\b/i,
          /(?:is\s+(?:hereby\s+)?granted|shall\s+have)[^.]{0,60}?to\s+pool\b/i,
          /\bpool\w*\s+or\s+unitiz\w*/i,
          /\bmay\s+(?:pool|unitize|combine)\b/i,
        ]);
        if (!pooling) {
          return { verdict: 'info', match: null,
            body: 'The analyzer found no voluntary pooling clause. Note that in Oklahoma an operator can still force-pool your interest through the Corporation Commission, so the absence of a lease pooling clause does not mean your minerals cannot be pooled.',
            ask: 'If a pooling clause is added later, cap the unit size and require that your royalty be paid on a surface-acreage allocation.' };
        }
        // Search for the cap only inside the pooling clause — an acreage figure
        // elsewhere (the tract description, a depth limit) is not a unit cap
        const win = text.slice(pooling.index, pooling.index + 1500);
        const capped = findFirst(win, [
          // "not exceeding 640 acres" is the Producers 88 wording — the most common one
          /(?:not\s+(?:to\s+)?exceed(?:ing)?|(?:no|not)\s+(?:to\s+be\s+|be\s+)?(?:larger|greater|more)\s+than|(?:a\s+)?maximum\s+of|limited\s+to)\s+(?:approximately\s+)?(\d{2,4})\s*(?:surface\s+)?acres/i,
          /units?\s+(?:shall\s+)?not\s+exceed(?:ing)?\s+(\d{2,4})/i,
        ]);
        const antiDilution = findFirst(text, [
          /allocat\w*[^.]{0,120}?(?:surface\s+acre|acreage\s+basis|proportion\s+that\s+the\s+(?:number\s+of\s+)?acres)/i,
        ]);
        if (capped) {
          // A cap alone is standard printed-form language (the Producers 88 form
          // caps units at 640 acres), so it only grades favorable when the lease also
          // allocates production on an acreage basis — favorable needs explicit language
          return { verdict: antiDilution ? 'good' : 'info', match: capped,
            body: `Your lease grants pooling authority but caps the unit at about ${capped[1]} acres${antiDilution ? ' and allocates production on an acreage basis' : ''}. A cap matters because your royalty share is diluted in proportion to unit size — the bigger the unit, the smaller your slice of each well.`,
            ask: antiDilution ? 'Nothing pressing. Confirm the cap matches the spacing your area actually uses (640 acres is standard for Oklahoma horizontals).'
                              : 'Also require that production be <strong>allocated on a surface-acreage basis</strong>, so your share is computed transparently.' };
        }
        return { verdict: 'warn', match: pooling,
          body: 'Your lease grants the operator pooling authority with no acreage cap that the analyzer could find. Your royalty is diluted in proportion to the size of the unit, so uncapped pooling authority means the operator controls how thin your share is spread.',
          ask: 'Ask to cap units at <strong>640 acres for horizontal wells</strong> (or the standard spacing in your area) and require acreage-basis allocation.' };
      },
    },
    {
      id: 'shutin',
      title: 'Shut-in royalty',
      test(text, terms) {
        const shut = findFirst(text, [/shut[- ]?in\s+(?:royalty|payment|well)/i, /\bshut[- ]?in\b/i]);
        if (!shut) {
          return { verdict: 'info', match: null,
            body: 'The analyzer found no shut-in royalty clause. Without one, an operator generally cannot hold the lease with a non-producing well by making a nominal payment — which favors you.',
            ask: null };
        }
        const capped = findFirst(text, [
          /shut[- ]?in[^.]{0,220}?(?:not\s+(?:to\s+)?exceed(?:ing)?|(?:no|not)\s+(?:be\s+\w+\s+)?(?:more\s+than)|more\s+than|maximum\s+of|limited\s+to)[^.]{0,80}?(\d{1,2})\s*(?:cumulative\s+|consecutive\s+)?years?/i,
          /shut[- ]?in[^.]{0,220}?(\d{1,2})\s*(?:cumulative|consecutive)\s+years?/i,
          // Riders often invert it: "…longer than 2 consecutive years solely by
          // the shut-in royalty provision"
          /(\d{1,2})\s*(?:cumulative|consecutive)\s+years?[^.]{0,140}?shut[- ]?in/i,
        ]);
        const amt = terms.shutIn ? terms.shutIn.value : null;
        if (capped) {
          return { verdict: 'good', match: capped,
            body: `Your lease lets the operator hold the lease with shut-in payments${amt ? ' of ' + amt : ''}, but limits how long — the analyzer found a cap in the clause. A time limit is the key protection: it stops a lease being held indefinitely by a well that never sells a molecule.`,
            ask: 'Confirm the cap is cumulative (total years shut in), not consecutive — otherwise the operator can reset it by briefly producing.' };
        }
        return { verdict: 'warn', match: shut,
          body: `Your lease contains a shut-in royalty clause${amt ? ' (payment ' + amt + ')' : ''} with no time limit the analyzer could find. That can let an operator hold your minerals indefinitely with a small annual payment while producing nothing and paying you no royalty.`,
          ask: 'Ask to cap shut-in status at <strong>two cumulative years</strong>, and to raise the payment to a meaningful per-acre amount.' };
      },
    },
    {
      id: 'warranty',
      title: 'Warranty of title',
      test(text) {
        const noWarranty = findFirst(text, [
          /without\s+warranty\s+of\s+title/i,
          /this\s+lease\s+is\s+made\s+without\s+warranty/i,
          /no\s+warranty\s+of\s+title,?\s+(?:either\s+)?express\s+or\s+implied/i,
        ]);
        if (noWarranty) {
          return { verdict: 'good', match: noWarranty,
            body: 'Your lease appears to be made without warranty of title. This protects you: if a title defect later reduces your interest, you are not personally liable to the operator for royalties already paid.',
            ask: null };
        }
        const warranty = findFirst(text, [
          /lessor\s+hereby\s+warrants?\s+and\s+agrees?\s+to\s+defend\s+(?:the\s+)?title/i,
          /warrants?\s+and\s+agrees?\s+to\s+defend/i,
        ]);
        if (warranty) {
          return { verdict: 'warn', match: warranty,
            body: 'Your lease contains a general warranty of title. If your ownership turns out to be smaller than the lease recites — which is common in inherited minerals with complicated chains of title — the operator can recover the overpayment from you, potentially years later.',
            ask: 'Ask to change this to a <strong>special (limited) warranty</strong>, or to strike the warranty entirely and make the lease "without warranty of title, express or implied."' };
        }
        return { verdict: 'info', match: null,
          body: 'The analyzer did not find a clear warranty-of-title provision either way.',
          ask: 'Confirm with your attorney whether you are warranting title. Prefer "without warranty."' };
      },
    },
    {
      id: 'freeuse',
      title: 'Free use of gas and water',
      test(text) {
        const freeUse = findFirst(text, [
          /free\s+(?:use\s+)?of\s+(?:oil,?\s+)?gas[^.]{0,120}?(?:for\s+)?(?:operations?|drilling|producing)/i,
          /lessee\s+shall\s+have\s+(?:the\s+)?free\s+use\s+of\s+(?:oil,\s*)?gas,?\s*(?:coal,\s*)?(?:wood\s+and\s+)?water/i,
        ]);
        if (!freeUse) {
          return { verdict: 'info', match: null, body: 'No broad free-use clause found.', ask: null };
        }
        const limited = /free\s+use[^.]{0,200}?(?:on\s+(?:the\s+)?leased\s+premises|operations\s+(?:here)?on\s+(?:the\s+)?(?:leased\s+)?premises)/i.test(text);
        return { verdict: limited ? 'warn' : 'bad', match: freeUse,
          body: limited
            ? 'Your lease lets the operator use gas and water from your land at no cost for operations on the leased premises. That is common, but the volumes used are produced without paying you royalty on them.'
            : 'Your lease lets the operator use gas and water at no cost, and the analyzer did not find language limiting that use to operations on your own leased premises. Off-lease free use means your minerals can fuel operations elsewhere with no royalty to you.',
          ask: 'Ask to limit free use to <strong>operations on the leased premises only</strong>, and to exclude your household water well and any fresh water source you rely on.' };
      },
    },
    {
      id: 'continuous',
      title: 'Continuous development after the primary term',
      test(text) {
        // Must be tied to drilling successive wells — a bare "within N days shall
        // elapse" also appears in shut-in, payment and re-work clauses
        const cont = findFirst(text, [
          /continuous\s+(?:drilling|development|operations?)\s+(?:clause|program|obligation|shall|must|will)/i,
          /continuous\s+(?:drilling|development)\b[^.]{0,200}?(?:well|drill)/i,
          /(?:not\s+more\s+than|no\s+more\s+than)\s+\d{1,3}\s*days?\s+(?:shall\s+)?elapse[^.]{0,140}?(?:completion|commencement)[^.]{0,80}?well/i,
          /\d{1,3}\s*days?\s+(?:shall\s+)?elapse\s+between\s+the\s+completion\s+of\s+one\s+well/i,
        ]);
        if (cont) {
          return { verdict: 'good', match: cont,
            body: 'Your lease appears to require continuous development — the operator must keep drilling on a schedule after the primary term or lose undeveloped acreage. This pairs with a Pugh clause to keep your minerals from sitting idle under lease.',
            ask: 'Confirm the gap allowed between wells is short (120–180 days is typical) and that failure releases the undeveloped acreage automatically.' };
        }
        return { verdict: 'warn', match: null,
          body: 'The analyzer found no continuous-development or continuous-drilling obligation. Once production begins anywhere on the lease, the operator can hold it indefinitely with no obligation to drill additional wells.',
          ask: 'Ask for a <strong>continuous development clause</strong> requiring a new well every 120–180 days after the primary term, or release of the undrilled acreage.' };
      },
    },
    {
      id: 'surface',
      title: 'Surface protection',
      test(text) {
        const noSurface = findFirst(text, [
          /no\s+(?:well\s+shall\s+be\s+drilled|drilling|surface\s+operations)[^.]{0,120}?(?:on\s+the\s+surface|surface\s+of\s+(?:the\s+)?leased)/i,
          /lessee\s+shall\s+(?:have\s+)?no\s+right\s+to\s+use\s+the\s+surface/i,
          /waives?\s+(?:all\s+)?(?:rights?\s+of\s+)?surface\s+(?:use|access)/i,
        ]);
        if (noSurface) {
          return { verdict: 'good', match: noSurface,
            body: 'Your lease appears to bar surface operations on your land, so wells must be drilled from elsewhere. If you own or occupy the surface, this is a significant protection.',
            ask: null };
        }
        const damages = findFirst(text, [/(?:pay|compensate)[^.]{0,100}?(?:for\s+)?(?:surface\s+)?damages?/i]);
        return { verdict: 'info', match: damages,
          body: damages
            ? 'Your lease addresses surface damages. If you own the surface as well as the minerals, check that the damage payments are specific dollar amounts rather than a promise to negotiate later.'
            : 'The analyzer found no surface-use restriction or damage provision. If you own the surface, the operator generally has an implied right to use as much of it as reasonably necessary.',
          ask: 'If you own the surface, ask for <strong>no surface occupancy</strong> or a specific damages schedule (per pad, per rod of road, per tank battery).' };
      },
    },
    {
      id: 'payment',
      title: 'Royalty payment timing and interest',
      test(text) {
        // Exclude shut-in payment timing, which uses nearly identical wording and
        // otherwise gets reported as a royalty-payment protection the lease lacks
        const notShutIn = m => m && !/shut[- ]?in/i.test(
          text.slice(Math.max(0, m.index - 120), m.index + m[0].length + 40));
        const timing = [
          /within\s+(\d{2,3})\s+days[^.]{0,120}?(?:first\s+(?:sale|production)|royalt\w*\s+(?:shall\s+be\s+)?paid)/i,
          /royalt\w*[^.]{0,120}?(?:paid|payable)[^.]{0,80}?within\s+(\d{2,3})\s+days/i,
        ].map(re => re.exec(text)).find(notShutIn);
        const interest = [
          /interest\s+(?:at\s+the\s+rate\s+of\s+)?(\d{1,2})\s*(?:percent|%)[^.]{0,100}?(?:late|past\s+due|unpaid)/i,
          /(?:late|unpaid|past\s+due)[^.]{0,100}?interest\s+at/i,
        ].map(re => re.exec(text)).find(notShutIn);
        if (timing || interest) {
          return { verdict: 'good', match: timing || interest,
            body: 'Your lease specifies when royalty must be paid' + (interest ? ' and provides interest on late payments' : '') + '. Payment-timing language gives you a contractual remedy that is easier to enforce than a state statute.',
            ask: interest ? null : 'Ask to add <strong>interest on late royalty payments</strong> (statutory rates in Oklahoma run 6–12% depending on the reason for the delay).' };
        }
        return { verdict: 'info', match: null,
          body: 'The analyzer found no royalty payment-timing clause. Oklahoma law separately requires payment within 6 months of first sale and interest after that, so you are not without protection — but the lease itself is silent.',
          ask: 'Ask for royalty payable <strong>within 60 days of first sale</strong>, with interest on anything late.' };
      },
    },
    {
      id: 'assignment',
      title: 'Assignment and notice',
      test(text) {
        const assign = findFirst(text, [/(?:rights?\s+of\s+(?:either\s+)?part\w*|this\s+lease)[^.]{0,100}?may\s+be\s+assigned/i, /\bassignment\b[^.]{0,120}?(?:lease|interest)/i]);
        const notice = findFirst(text, [/(?:written\s+notice|notify)[^.]{0,140}?assign/i]);
        if (assign && !notice) {
          return { verdict: 'warn', match: assign,
            body: 'Your lease is freely assignable and the analyzer found no requirement to notify you. Leases are traded frequently — you can end up with an operator you never negotiated with and no notice of who owes you money.',
            ask: 'Ask for <strong>written notice of any assignment within 30 days</strong>, so you always know who is responsible for your royalty.' };
        }
        return { verdict: 'info', match: notice || assign,
          body: notice ? 'Your lease addresses assignment and appears to require notice.' : 'No unusual assignment terms detected.',
          ask: null };
      },
    },
  ];

  function analyzeLeaseClauses(text, terms) {
    return LEASE_RULES.map(rule => {
      let res;
      try { res = rule.test(text, terms); } catch { res = null; }
      if (!res) return null;
      return { id: rule.id, title: rule.title, ...res };
    }).filter(Boolean);
  }

  /* ----- Rider builder -----
     Sample addendum language for each provision the review flagged as costly or
     worth negotiating. Written in plain drafting style for an owner to take to
     an attorney or a landman; it is a starting point for a conversation, not a
     form to sign. Ordered the way a lease is usually read. */
  const RIDER_CLAUSES = {
    deductions: {
      heading: 'Royalty free of post-production costs',
      text: 'Notwithstanding anything to the contrary in this lease, all royalties shall be calculated on the gross proceeds received by Lessee, or by any affiliate of Lessee, in an arm\'s-length sale, and shall be free of all costs and expenses of production and post-production, including gathering, compression, dehydration, treating, processing, transportation and marketing, whether incurred before or after the point of sale.',
    },
    pugh: {
      heading: 'Release of undeveloped acreage and depths',
      text: 'At the end of the primary term, or of any continuous development period, whichever is later, this lease shall terminate as to all lands not included in a unit then producing in paying quantities, and as to all depths more than 100 feet below the deepest depth drilled in each such unit. Lessee shall deliver a recordable release of the terminated lands and depths within 60 days.',
    },
    pooling: {
      heading: 'Limits on pooling',
      text: 'Lessee may not pool or unitize the leased premises into a unit larger than 640 acres for a horizontal well, or the spacing set by the Oklahoma Corporation Commission if smaller. Production shall be allocated to the leased premises in the proportion that its surface acreage bears to the total surface acreage in the unit.',
    },
    shutin: {
      heading: 'Shut-in limit',
      text: 'Shut-in royalty shall be $25.00 per net mineral acre per year, paid within 30 days after a well is shut in and annually thereafter. This lease may not be maintained by shut-in payments for more than two cumulative years.',
    },
    warranty: {
      heading: 'No warranty of title',
      text: 'This lease is made without warranty of title, express or implied. If Lessor owns less than the entire mineral interest in the leased premises, royalties and any bonus shall be reduced proportionately, and that reduction shall be Lessee\'s sole remedy.',
    },
    freeuse: {
      heading: 'Free use limited to the leased premises',
      text: 'Lessee\'s free use of oil, gas and water is limited to operations on the leased premises. Lessee shall not use water from any domestic well, stock pond or other water source of Lessor without Lessor\'s written consent.',
    },
    continuous: {
      heading: 'Continuous development',
      text: 'After the primary term, this lease shall remain in force as to lands outside producing units only so long as Lessee commences drilling a new well within 180 days after completing the previous well.',
    },
    surface: {
      heading: 'Surface protection',
      text: 'Lessee shall pay Lessor for all damage to the surface, growing crops, livestock, fences and improvements caused by its operations, shall bury pipelines below plow depth, and shall restore the surface as nearly as practicable to its original condition when operations end.',
    },
    payment: {
      heading: 'Timely payment',
      text: 'Royalties shall be paid within 120 days after the first sale of production and within 60 days after the end of each month thereafter. Royalties not paid when due shall bear interest at the rate provided by Oklahoma law for late royalty payments.',
    },
    assignment: {
      heading: 'Notice of assignment',
      text: 'No assignment of this lease or of any interest in it shall bind Lessor until Lessor receives written notice of the assignment and a copy of the recorded instrument.',
    },
  };

  function buildRider(findings, terms) {
    const flagged = new Set((findings || []).filter(f => f.verdict === 'bad' || f.verdict === 'warn').map(f => f.id));
    const paragraphs = Object.keys(RIDER_CLAUSES)
      .filter(id => flagged.has(id))
      .map((id, i) => ({ id, n: i + 1, heading: RIDER_CLAUSES[id].heading, text: RIDER_CLAUSES[id].text }));
    const t = terms || {};
    const desc = [t.legal && t.legal.value, t.county && t.county.value].filter(Boolean).join(', ');
    return {
      title: 'Exhibit A: Addendum to Oil and Gas Lease',
      recital: `This addendum is attached to and made part of the Oil and Gas Lease${t.date ? ' dated the ' + t.date.value : ''} between the undersigned Lessor and Lessee${desc ? ', covering lands in ' + desc : ''}. Where this addendum conflicts with the printed lease, this addendum controls.`,
      paragraphs,
    };
  }

  const api = { normalizeLeaseText, extractLeaseTerms, analyzeLeaseClauses, LEASE_RULES, RIDER_CLAUSES, buildRider };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MCLease = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
