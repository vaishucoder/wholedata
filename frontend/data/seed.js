/* =====================================================================
   SEED DATA: DAKSHAM 3.AI
   Event content (names, themes, rounds, rules, judging, skills) comes from
   the organisers' event brief in theme/event-briefs.txt.

   STILL PLACEHOLDER. Not in the brief, so replace before launch:
     - fest dates (starts_at / ends_at), venue, college name, contact details, socials
     - event times, venues, fees, prize amounts, coordinators, registration links
   Fields left empty ('' / null / []) show as "To be announced" or are hidden.
   Stalls, sponsors, team and schedule are empty until real data exists;
   the site hides those sections or shows a "coming soon" message.

   The shape mirrors the database exactly (see backend/schema.sql → site_bundle()).
   This file is used only when FEST_CONFIG.source === 'local'.
   Times are ISO 8601 with the IST offset (+05:30).
   ===================================================================== */
window.FEST_SEED = {
  settings: {
    title_lines: ['DAKSHAM', '3.AI'],
    short_name: 'DAKSHAM',
    edition: '3.AI',
    tagline: 'Five challenges where ideas meet real customers, real brands and real problems.',
    intro: 'Daksham 3.AI is a three-day festival of hands-on challenges in entrepreneurship, sustainable design, health awareness, business strategy and digital marketing.\n\nParticipants turn waste into products and sell them on campus, redesign old clothes into new outfits and décor, separate medical fact from myth, solve business case studies and promote real sponsors through reels. AI runs through the fest as a tool for research and evaluation, always checked by human judges.',
    core_message: 'Don’t just present an idea. Make it, sell it, defend it.',
    starts_at: '2026-12-11T09:00:00+05:30',   // PLACEHOLDER date
    ends_at: '2026-12-13T18:00:00+05:30',     // PLACEHOLDER date
    venue: 'Main Campus',                      // PLACEHOLDER
    entry_note: '',
    poster_stamp: 'Five events',
    prize_pool: '',
    college_name: 'Your College',              // PLACEHOLDER
    org_name: 'Daksham Organising Committee',
    about_panels: [
      { label: 'Make it', glyph: '01', title: 'Create something real', text: 'Turn waste materials and old clothes into products people actually want, against the clock and with a surprise material thrown in.' },
      { label: 'The rule', glyph: '02', quote: 'Don’t just present an idea. Make it, sell it, defend it.' },
      { label: 'Prove it', glyph: '03', title: 'Face a real audience', text: 'Sell to customers on campus, defend a strategy under cross-questioning, and promote real sponsors to a real audience online.' }
    ],
    marquee: ['Trash to Cash', 'Cure or Myth', 'Style the Future', 'Markethon', 'Reel Rush', 'Three days', 'Five challenges'],
    faq: [
      { q: 'Who can take part?', a: 'The challenges are open to interested students. Each event page lists whether you enter alone or as a team.' },
      { q: 'Do I enter alone or in a team?', a: 'It depends on the event. Cure or Myth is for teams of three. Style the Future and Reel Rush are individual. Trash to Cash and Markethon accept individuals or teams.' },
      { q: 'Can I use AI tools?', a: 'In Markethon you may use AI for research, brainstorming and data interpretation, but you must verify the information and justify your recommendations. In Cure or Myth, AI assists the evaluation of answers and judges verify the final scores.' },
      { q: 'How do I register?', a: 'Open the event from the Events page. Registration links are added to each event page when registration opens. Watch the Updates page.' },
      { q: 'Do I keep the money from Trash to Cash sales?', a: 'Yes. Participants retain the money earned through their sales.' }
    ],
    contact_email: 'daksham@yourcollege.edu',  // PLACEHOLDER
    contact_phone: '',
    address: 'Main Campus, Your College, Your City', // PLACEHOLDER
    map_url: '',
    socials: []
  },

  categories: [
    { slug: 'make-and-sell', name: 'Make & Sell', glyph: 'M', sort_order: 1 },
    { slug: 'business', name: 'Business & Marketing', glyph: 'B', sort_order: 2 },
    { slug: 'health', name: 'Health & Science', glyph: 'H', sort_order: 3 }
  ],

  /* Event fields beyond the basics:
       when_note  free-text timing shown when exact times are not fixed
       duration   total running time, if known
       rounds     [{ title, time?, points: [] }]  →  "How it works"
       judging    [{ label, weight? , detail? }]  →  "Judging"
       skills     []                               →  "Skills you'll use"
       challenge  the closing line of the brief, shown as a pull quote */
  events: [
    { slug: 'trash-to-cash', title: 'Trash to Cash', category: 'make-and-sell', glyph: '01', status: 'published', is_featured: false, sort_order: 1,
      tagline: 'Turning waste into wealth.',
      description: 'An entrepreneurship challenge: transform waste materials into creative, useful and marketable products, then sell them on campus to real customers: students, faculty, staff and visitors.\n\nYou won’t know the materials in advance, and every team gets one surprise material that must go into the final product. The challenge doesn’t end at making something attractive. You have to understand what people want, create value and sell it.',
      rules: [
        'Register individually or as a team.',
        'Materials are not revealed in advance. Each participant or team receives about 5–10 waste materials (stones, plastic bottles, cardboard, newspapers, bottle caps, packaging and similar).',
        'The product must be made during the event, using the provided materials.',
        'Every participant or team receives one surprise material that must be used meaningfully. Leaving it out may cost marks.',
        'All selling must be completed within the 60-minute marketplace round.',
        'Submit your sales records for verification after the selling round.',
        'Participants keep the money they earn from their sales.'
      ],
      rounds: [
        { title: 'Registration and material distribution', time: '10 min', points: ['Collect your set of 5–10 waste materials, plus one surprise material.', 'Rules and instructions follow (10 min).'] },
        { title: 'The creation challenge', time: '60 min', points: ['Turn the materials into a valuable product: décor, accessories, utility items, artwork or anything that would attract a buyer.'] },
        { title: 'The surprise material', points: ['Your surprise material must be built into the final product. It tests adaptability with unexpected resources.'] },
        { title: 'Inspection and preparation', time: '10 min', points: ['Products are checked before they go to market.'] },
        { title: 'Campus marketplace: live selling', time: '60 min', points: ['Sell across campus: explain your product, convince customers, negotiate prices and close real sales.'] },
        { title: 'Sales verification and winner', time: '25 min', points: ['Sales records are verified (15 min) and the winner is announced (10 min).'] }
      ],
      judging: [
        { label: 'Creativity' }, { label: 'Product quality' }, { label: 'Effective use of materials' },
        { label: 'Marketing ability' }, { label: 'Communication' }, { label: 'Actual sales performance' }
      ],
      skills: ['Creative thinking', 'Product design', 'Entrepreneurship', 'Marketing and sales', 'Negotiation', 'Pricing', 'Time management', 'Sustainability'],
      challenge: 'Turn waste into a product, your creativity into a business, and your product into cash.',
      duration: '2 h 55 min', when_note: '',
      starts_at: null, ends_at: null, venue: '',
      team_size: 'Solo or team', entry_fee: '', prize: 'Winner title + keep your sales',
      registration_url: '', registration_deadline: null, registration_open: false,
      image_url: '', coordinators: [] },

    { slug: 'cure-or-myth', title: 'Cure or Myth', category: 'health', glyph: '02', status: 'published', is_featured: false, sort_order: 2,
      tagline: 'Separating medical facts from fiction.',
      description: 'A health-awareness competition for teams of three that tests your understanding of modern medicine, Ayurveda and traditional practices, and the myths people commonly believe.\n\nEach member has a fixed role. The Modern Medicine member explains conventional, evidence-based approaches. The Ayurveda member presents traditional approaches and is clear about the limits of their evidence. The Myth Buster identifies misconceptions and explains whether a belief is supported, false or unproven.\n\nIt is not a quiz: you research, analyse, discuss and justify your answers. AI-assisted evaluation checks relevance, accuracy and scientific reasoning, and judges verify every score.',
      rules: [
        'Teams of exactly three, one member per role: Modern Medicine, Ayurveda & Traditional Approaches, Myth Buster.',
        'Answers in Rounds 1 and 2 are submitted through Google Forms within a fixed time limit.',
        'In Round 1, each member answers for their own role.',
        'Do not attempt an unsupported diagnosis. Explain when professional medical attention is needed.',
        'AI assists the evaluation. Judges verify final scores against a predefined answer key and reliable medical references.'
      ],
      rounds: [
        { title: 'The health challenge', points: ['Each team gets a health problem, for example how to deal with a headache, and each member answers from their role.', 'Topics may include fever, common cold, digestion, sleep, skin care and hair fall.', 'Judges shortlist the best teams for Round 2.'] },
        { title: 'Fact or fiction: the myth detector', time: '20 marks', points: ['Classify 5–7 health claims as Fact, Myth or Unverified, with a short explanation for each.', 'Example: “Antibiotics can cure viral infections.”', 'Correct classification: 14 marks (2 per statement). Reasoning: 6 marks.'] },
        { title: 'The health crisis: think, research, respond', points: ['Analyse a real-life-inspired scenario as a team and present to the judges within a time limit.', 'Cover possible concerns, the evidence-based approach, whether traditional approaches have credible evidence, misleading advice, and when to see a doctor.'] }
      ],
      judging: [
        { label: 'Accuracy and scientific understanding' }, { label: 'Critical thinking and problem-solving' },
        { label: 'Research and information verification' }, { label: 'Team coordination' },
        { label: 'Communication and presentation' }, { label: 'Telling facts from misinformation' }
      ],
      skills: ['Health awareness', 'Critical thinking', 'Information verification', 'Scientific reasoning', 'Teamwork', 'Presentation', 'AI-assisted research'],
      challenge: 'Question the belief, verify the fact, and separate the cure from the myth.',
      duration: '', when_note: '',
      starts_at: null, ends_at: null, venue: '',
      team_size: 'Teams of 3', entry_fee: '', prize: '',
      registration_url: '', registration_deadline: null, registration_open: false,
      image_url: '', coordinators: [] },

    { slug: 'style-the-future', title: 'Style the Future', category: 'make-and-sell', glyph: '03', status: 'published', is_featured: false, sort_order: 3,
      tagline: 'Redefining fashion through sustainability.',
      description: 'A sustainable fashion and design challenge. You receive old or discarded clothing about 4–5 days before the event and transform it into something new, valuable and commercially appealing.\n\nChoose one category. In Fashion Transformation you create a new wearable outfit, for example old jeans into a jacket, skirt or bag, or patchwork from several garments. In Creative Décor Transformation you create décor or lifestyle products such as wall hangings, cushion covers, fabric lampshades or organisers.\n\nAt Daksham you showcase your work, tell its design story, give it a brand identity, explain its environmental value and get the chance to sell it.',
      rules: [
        'Individual entry only.',
        'Choose one category: Fashion Transformation or Creative Décor Transformation.',
        'The main material must be the clothing supplied by the organising team.',
        'Basic additional materials and accessories are allowed, within the event guidelines.',
        'Give your creation a name and a small brand label or product tag.'
      ],
      rounds: [
        { title: 'Registration and material distribution', time: '4–5 days before', points: ['Register, pick your category and collect your clothing materials.'] },
        { title: 'Design and creation', points: ['Cut, stitch, redesign and combine the supplied materials on your own time.'] },
        { title: 'Runway and exhibition', points: ['Fashion entries walk a short runway. Décor entries are shown in the exhibition space.', 'Explain your design, materials and the idea behind it.'] },
        { title: 'Design story and brand', points: ['Present your product name, brand tag, inspiration and how the original clothing was transformed.'] },
        { title: 'Sustainability impact', points: ['Explain how your creation reduces textile waste and promotes sustainable fashion.'] },
        { title: 'Exhibition and selling', points: ['Meet students, faculty and visitors, and sell to interested buyers.'] },
        { title: 'Judging and winner', points: ['Customer interest and sales also count towards the final result.'] }
      ],
      judging: [
        { label: 'Creativity and uniqueness', weight: 15 }, { label: 'Design and aesthetic appeal', weight: 15 },
        { label: 'Craftsmanship and finishing', weight: 15 }, { label: 'Sustainable use of materials', weight: 15 },
        { label: 'Design story and presentation', weight: 10 }, { label: 'Branding and product identity', weight: 10 },
        { label: 'Runway / exhibition presentation', weight: 10 }, { label: 'Commercial appeal and customer response', weight: 10 }
      ],
      skills: ['Fashion design', 'Upcycling', 'Stitching and craftsmanship', 'Colour and aesthetics', 'Branding', 'Marketing and selling', 'Sustainable thinking'],
      challenge: 'Don’t follow fashion. Redefine it. Turn old into gold and style the future.',
      duration: '', when_note: 'Materials 4–5 days before · showcase at Daksham',
      starts_at: null, ends_at: null, venue: '',
      team_size: 'Solo', entry_fee: '', prize: '',
      registration_url: '', registration_deadline: null, registration_open: false,
      image_url: '', coordinators: [] },

    { slug: 'markethon', title: 'Markethon', category: 'business', glyph: '04', status: 'published', is_featured: false, sort_order: 4,
      tagline: 'Think. Analyse. Strategise. Solve.',
      description: 'A corporate case study and business problem-solving challenge. Think like an entrepreneur, strategist and consultant: understand a real-world business problem, find its root cause, research the market and build a practical, budget-aware solution.\n\nCases can cover marketing, technology, finance, sales, operations or customer relations. The organisers aim to source real challenges from partner companies. If that isn’t possible, they will prepare cases based on real market situations.\n\nShortlisted participants pitch to the judging panel, which may include corporate representatives, and defend their strategy under cross-questioning.',
      rules: [
        'Enter individually or as a team.',
        'AI tools may be used for research, brainstorming and data interpretation, but you must verify the information and justify your recommendations.',
        'Solutions must respect the company’s financial limits.',
        'Shortlisted participants present and then answer judges’ cross-questions.'
      ],
      rounds: [
        { title: 'Case study distribution', points: ['Receive a business case, for example high website traffic but a low conversion rate, or rising costs and falling profits.'] },
        { title: 'Research and root-cause analysis', points: ['Understand the situation, customers and market, and find why the problem exists, not just its symptoms.'] },
        { title: 'Strategy and solution', points: ['Cover the problem, proposed solution, what makes it innovative, the implementation plan, budget and expected results.'] },
        { title: 'Corporate pitch', points: ['Shortlisted participants present to the judges and defend their ideas under cross-questioning.'] },
        { title: 'Evaluation and winners', points: ['1st, 2nd and 3rd positions, plus special awards for Best Strategic Solution and Most Innovative Idea.'] }
      ],
      judging: [
        { label: 'Innovation' }, { label: 'Practicality' }, { label: 'Research' },
        { label: 'Financial feasibility' }, { label: 'Overall business impact' }
      ],
      skills: ['Business strategy', 'Market research', 'Root-cause analysis', 'Financial planning', 'Data interpretation', 'AI-assisted research', 'Presentation'],
      challenge: 'Think like a strategist. Analyse like a consultant. Solve like a leader.',
      duration: '', when_note: '',
      starts_at: null, ends_at: null, venue: '',
      team_size: 'Solo or team', entry_fee: '', prize: 'Top 3 + 2 special awards',
      registration_url: '', registration_deadline: null, registration_open: false,
      image_url: '', coordinators: [] },

    { slug: 'reel-rush', title: 'Reel Rush', category: 'business', glyph: '05', status: 'published', is_featured: false, sort_order: 5,
      tagline: 'Create. Promote. Engage. Win.',
      description: 'A social media reel challenge that runs across Daksham. Pick one of the official Daksham sponsors and create an original promotional reel for its brand, product or service.\n\nPublish it on your own public account and compete for genuine engagement. Creative awards are judged by a panel, not just by numbers, so a smart idea can beat a big following.',
      rules: [
        'Choose one sponsor from the official list shared by the organisers.',
        'The reel must be original and published from your own public account.',
        'Tag the sponsor and the official Daksham account, use the official event hashtag and mention the sponsor in the caption.',
        'Keep the reel public until verification is complete.',
        'Only engagement received before 11:59 PM on Day 2 counts.',
        'You may be asked for screenshots of your insights: views, likes, comments and shares.',
        'Fake engagement, bought views, bots or artificial likes and comments lead to disqualification.'
      ],
      rounds: [
        { title: 'Sponsor selection', time: 'Before the fest', points: ['The sponsor list is announced. Pick the one that fits your idea.'] },
        { title: 'Create and publish', time: 'Day 1', points: ['Storytelling, product demos, humour or trending formats adapted to the brand.'] },
        { title: 'Engagement challenge', time: 'Day 1 – Day 2', points: ['Keep promoting your reel. Engagement is recorded at 11:59 PM on Day 2.'] },
        { title: 'Verification and winners', time: 'Day 3', points: ['Organisers verify each reel’s performance. Winners are announced on Daksham’s social media.'] }
      ],
      judging: [
        { label: 'Highest Views', detail: 'Maximum genuine reel views' },
        { label: 'Highest Engagement', detail: 'Maximum combined audience interaction' },
        { label: 'Best Creative Reel', detail: 'Creativity and originality (panel)' },
        { label: 'Best Sponsor Promotion', detail: 'Quality of brand representation (panel)' }
      ],
      skills: ['Content creation', 'Video shooting and editing', 'Storytelling', 'Social media marketing', 'Digital branding', 'Audience engagement'],
      challenge: 'Create content. Build influence. Promote brands. Make an impact.',
      duration: '', when_note: 'Day 1 → Day 2, 11:59 PM',
      starts_at: null, ends_at: null, venue: 'Online · your own account',
      team_size: 'Solo', entry_fee: '', prize: 'Gifts & prizes',
      registration_url: '', registration_deadline: null, registration_open: false,
      image_url: '', coordinators: [] }
  ],

  stalls: [],

  announcements: [
    { id: 'd1', title: 'The five Daksham 3.AI challenges are out', body: 'Trash to Cash, Cure or Myth, Style the Future, Markethon and Reel Rush. Read the rounds and rules on each event page. Registration links will be added when registration opens.', priority: 'high', pinned: true, status: 'published',
      link_url: 'events.html', link_label: 'See the challenges', starts_at: '2026-11-06T09:00:00+05:30', ends_at: '2026-12-13T18:00:00+05:30' },
    { id: 'd2', title: 'Style the Future: materials come early', body: 'Participants receive their clothing materials about 4–5 days before the event, so register early to get the full design time.', priority: 'normal', pinned: false, status: 'published',
      link_url: 'event.html?e=style-the-future', link_label: 'Event details', starts_at: '2026-11-06T09:00:00+05:30', ends_at: '2026-12-13T18:00:00+05:30' }
  ],

  /* Empty until event times are fixed. The schedule page shows "Timetable coming soon". */
  schedule: [],

  sponsors: [],

  team: []
};
