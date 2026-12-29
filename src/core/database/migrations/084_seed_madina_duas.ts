import type { Knex } from 'knex';

/**
 * Duas from the "ДУО" document (uz_cyr source) that migration 074 did not have:
 *
 * - travel: stopping at a place on the way (Al-Mu'minun 29) — placed after
 *   "boarding" (sort_order 4), so every dua from 4 on moves down by one.
 * - madina (new category), appended after the last dua: seeing the city, love
 *   of Madina, entering Masjid an-Nabawi, greeting the Prophet ﷺ, Quba mosque,
 *   Uhud martyrs, Baqi' cemetery, the general greeting of the graves.
 *
 * The journey duas at the start of the document (setting out, boarding, flying
 * over water, during the journey) are already seeded by 074 and are skipped.
 *
 * - uz_cyr text is taken from the document as-is (only "namoz" → "намоз").
 * - uz_latin is converted mechanically from uz_cyr (same `toLatin` as 074, the
 *   spelling the Hajji Guide app uses).
 * - en / ru are draft translations and should be reviewed by a scholar.
 */

type Lang = 'en' | 'ru' | 'uz_latin' | 'uz_cyr';
type Tr = {
  title?: string;
  situation?: string;
  transliteration?: string;
  translation?: string;
  context?: string;
};
type Seed = {
  category: string;
  arabic: string;
  reference: string;
  translations: Record<Exclude<Lang, 'uz_latin'>, Tr>;
};

// ---------------------------------------------------------------------------
// uz_cyr -> uz_latin (copied from 074: migrations must not import each other)
// ---------------------------------------------------------------------------

const CYR_TO_LAT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ё: 'yo', ж: 'j', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's',
  т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh',
  ъ: '’', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o‘', қ: 'q',
  ғ: 'g‘', ҳ: 'h',
};
const VOWELS = new Set('аеёиоуўэюяАЕЁИОУЎЭЮЯ');

function toLatin(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const lower = ch.toLowerCase();
    const isUpper = ch !== lower;
    let lat: string;
    if (lower === 'е') {
      const prev = i > 0 ? text[i - 1] : '';
      const wordStart = !prev || !/[\p{L}]/u.test(prev);
      const afterVowel = VOWELS.has(prev) && prev.toLowerCase() !== 'е';
      lat = wordStart || afterVowel || 'ъьЪЬ'.includes(prev) ? 'ye' : 'e';
    } else if (lower in CYR_TO_LAT) {
      lat = CYR_TO_LAT[lower];
    } else {
      out += ch;
      continue;
    }
    if (isUpper && lat) {
      const next = i + 1 < text.length ? text[i + 1] : '';
      const allCaps = next !== '' && next !== next.toLowerCase();
      lat = allCaps ? lat.toUpperCase() : lat[0].toUpperCase() + lat.slice(1);
    }
    out += lat;
  }
  return out;
}

function withLatin(t: Seed['translations']): Record<Lang, Tr> {
  const c = t.uz_cyr;
  const conv = (s?: string) => (s == null ? undefined : toLatin(s));
  return {
    ...t,
    uz_latin: {
      title: conv(c.title),
      situation: conv(c.situation),
      transliteration: conv(c.transliteration),
      translation: conv(c.translation),
      context: conv(c.context),
    },
  };
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

/** Goes into the travel list right after "boarding a plane or vehicle" (074, sort_order 3). */
const STOP_SORT_ORDER = 4;

const STOP: Seed = {
  category: 'travel',
  arabic: 'رَبِّ أَنْزِلْنِي مُنْزَلًا مُبَارَكًا وَأَنْتَ خَيْرُ الْمُنْزِلِينَ.',
  reference: "Al-Mu'minun 23:29",
  translations: {
    en: {
      title: 'Stopping at a place on the way',
      situation: 'When stopping somewhere during the journey — to rest or for any other reason',
      transliteration: 'Rabbi anzilnī munzalan mubārakan wa anta khayru-l-munzilīn',
      translation: 'My Lord, let me land at a blessed landing place, for You are the best of those who bring to land.',
    },
    ru: {
      title: 'При остановке в пути',
      situation: 'Когда в пути останавливаетесь где-либо — на отдых или по другой причине',
      transliteration: 'Rabbi anzilnī munzalan mubārakan wa anta khayru-l-munzilīn',
      translation: 'Господи, высади меня в благословенном месте, ведь Ты — Лучший из тех, кто даёт пристанище.',
    },
    uz_cyr: {
      title: 'Бирор манзилга тушганда ўқиладиган дуо',
      situation: 'Сафар давомида бирор жойга дам олиш ёки бошқа сабаб туфайли тушилганда',
      transliteration: 'Робби, анзилний мунзалан мубаарокан ва анта хойрул мунзилийн',
      translation: 'Роббим, мени муборак манзилга туширгин, Сен манзилга туширувчиларнинг энг яхшисисан.',
    },
  },
};

const ENTER_MOSQUE_ARABIC = 'بِسْمِ اللَّهِ وَالسَّلَامُ عَلَى رَسُولِ اللَّهِ، اللَّهُمَّ افْتَحْ لِي أَبْوَابَ رَحْمَتِكَ';
const ENTER_MOSQUE_EN = 'Bismillāhi wa-s-salāmu ʿalā rasūli-llāh. Allāhumma-ftaḥ lī abwāba raḥmatik';
const ENTER_MOSQUE_UZ = 'Бисмиллаҳи вассаламу ъала расулиллаҳ. Аллоҳумма фтаҳ лий абваба раҳматик.';

const GRAVES_ARABIC =
  'السَّلَامُ عَلَيْكُمْ أَهْلَ الدِّيَارِ مِنَ الْمُؤْمِنِينَ وَالْمُسْلِمِينَ، وَإِنَّا إِنْ شَاءَ اللَّهُ بِكُمْ لَاحِقُونَ، نَسْأَلُ اللَّهَ لَنَا وَلَكُمُ الْعَافِيَةَ';

/** In the order of a visit to Madina. */
const MADINA: Seed[] = [
  {
    category: 'madina',
    arabic:
      'اللَّهُمَّ رَبَّ السَّمَاوَاتِ السَّبْعِ وَمَا أَظْلَلْنَ، وَرَبَّ الْأَرَضِينَ السَّبْعِ وَمَا أَقْلَلْنَ، وَرَبَّ الشَّيَاطِينِ وَمَا أَضْلَلْنَ، وَرَبَّ الرِّيَاحِ وَمَا ذَرَيْنَ، فَإِنَّا نَسْأَلُكَ خَيْرَ هَذِهِ الْقَرْيَةِ وَخَيْرَ أَهْلِهَا وَخَيْرَ مَا فِيهَا، وَنَعُوذُ بِكَ مِنْ شَرِّهَا وَشَرِّ أَهْلِهَا وَشَرِّ مَا فِيهَا',
    reference: 'Hisn al-Muslim',
    translations: {
      en: {
        title: 'On seeing Madina',
        situation: 'When the city of Madina comes into sight',
        transliteration:
          'Allāhumma rabba-s-samāwāti-s-sabʿi wa mā aẓlaln, wa rabba-l-araḍīna-s-sabʿi wa mā aqlaln, wa rabba-sh-shayāṭīni wa mā aḍlaln, wa rabba-r-riyāḥi wa mā dharayn. Fa-innā nasʾaluka khayra hādhihi-l-qaryati wa khayra ahlihā wa khayra mā fīhā, wa naʿūdhu bika min sharrihā wa sharri ahlihā wa sharri mā fīhā',
        translation:
          'O Allah, Lord of the seven heavens and all they shade, Lord of the seven earths and all they carry, Lord of the devils and all they lead astray, Lord of the winds and all they scatter: we ask You for the good of this town, the good of its people and the good of all that is in it, and we seek refuge in You from its evil, the evil of its people and the evil of all that is in it.',
      },
      ru: {
        title: 'При виде Медины',
        situation: 'Когда показался город Медина',
        transliteration:
          'Allāhumma rabba-s-samāwāti-s-sabʿi wa mā aẓlaln, wa rabba-l-araḍīna-s-sabʿi wa mā aqlaln, wa rabba-sh-shayāṭīni wa mā aḍlaln, wa rabba-r-riyāḥi wa mā dharayn. Fa-innā nasʾaluka khayra hādhihi-l-qaryati wa khayra ahlihā wa khayra mā fīhā, wa naʿūdhu bika min sharrihā wa sharri ahlihā wa sharri mā fīhā',
        translation:
          'О Аллах, Господь семи небес и того, что они осеняют, Господь семи земель и того, что они носят, Господь шайтанов и тех, кого они сбили с пути, Господь ветров и того, что они развеивают! Просим Тебя о благе этого города, благе его жителей и благе всего, что в нём, и прибегаем к Тебе от его зла, зла его жителей и зла всего, что в нём.',
      },
      uz_cyr: {
        title: 'Мадина шаҳрини кўрганда',
        situation: 'Мадинаи мунаввара шаҳри кўринганда',
        transliteration:
          'Аллоҳумма раббас самаваатис сабъи ва маа азлалн, ва раббал арозийна ссабъи ва маа ақлалн, ва раббаш шаёотийни ва маа азлалн, ва раббар рийаҳи ва маа зарайн. Фа инна насъалука хойра ҳазиҳил қарйати ва хойра аҳлиҳа ва хойра маа фийҳа, ва наъузу бика мин шарриҳа ва шарри аҳлиҳа ва шарри маа фийҳа.',
        translation:
          'Эй еттита осмоннинг ва улар соя солган нарсаларнинг, еттита ернинг ва улар кўтарган нарсаларнинг, шайтонлар ва улар адаштирган кишиларнинг, шамоллар ва улар учирган нарсаларнинг Робби! Биз Сендан бу шаҳарнинг, аҳлининг ва ундаги барча нарсанинг яхшилигини сўраймиз, унинг, аҳлининг ва ундаги нарсаларнинг ёмонлигидан паноҳ тилаймиз.',
      },
    },
  },
  {
    category: 'madina',
    arabic: 'اللَّهُمَّ حَبِّبْ إِلَيْنَا الْمَدِينَةَ كَحُبِّنَا مَكَّةَ أَوْ أَشَدَّ، وَصَحِّحْهَا، وَبَارِكْ لَنَا فِي مُدِّهَا وَصَاعِهَا',
    reference: 'Sahih al-Bukhari, Sahih Muslim',
    translations: {
      en: {
        title: 'Love of Madina',
        situation: 'While staying in Madina',
        transliteration: 'Allāhumma ḥabbib ilayna-l-Madīnata ka-ḥubbinā Makkata aw ashadd, wa ṣaḥḥiḥhā, wa bārik lanā fī muddihā wa ṣāʿihā',
        translation:
          'O Allah, make Madina as dear to us as Makkah, or even dearer, make it healthy, and bless us in its mudd and its saʿ (its measures).',
      },
      ru: {
        title: 'Любовь к Медине',
        situation: 'Во время пребывания в Медине',
        transliteration: 'Allāhumma ḥabbib ilayna-l-Madīnata ka-ḥubbinā Makkata aw ashadd, wa ṣaḥḥiḥhā, wa bārik lanā fī muddihā wa ṣāʿihā',
        translation:
          'О Аллах, сделай Медину любимой для нас так же, как Мекку, или ещё сильнее, сделай её здоровой и благослови для нас её мудд и са‘ (её меры).',
      },
      uz_cyr: {
        title: 'Мадина муҳаббати дуоси',
        situation: 'Мадинаи мунавварада бўлган пайтда',
        transliteration: 'Аллоҳумма ҳаббиб илайнал Мадийната каҳуббина Макката ав ашадд, ва саҳҳиҳҳа, ва борик лана фи муддиҳа ва соъиҳа.',
        translation:
          'Эй Аллоҳ, бизга Мадинани Маккани яхши кўрганимиздек ёки ундан ҳам кучлироқ севдир, уни соғлом қил ва унинг мудди ҳамда соъида (ўлчовларида) бизга барака бер.',
      },
    },
  },
  {
    category: 'madina',
    arabic: ENTER_MOSQUE_ARABIC,
    reference: 'Sunan Abi Dawud, Sunan Ibn Majah',
    translations: {
      en: {
        title: 'Entering Masjid an-Nabawi',
        situation: 'When entering the Prophet’s Mosque',
        transliteration: ENTER_MOSQUE_EN,
        translation: 'In the name of Allah, and peace be upon the Messenger of Allah. O Allah, open for me the gates of Your mercy.',
        context: 'Enter the mosque with the right foot first.',
      },
      ru: {
        title: 'Вход в Мечеть Пророка',
        situation: 'При входе в Масджид ан-Набави',
        transliteration: ENTER_MOSQUE_EN,
        translation: 'С именем Аллаха, мир посланнику Аллаха. О Аллах, открой мне врата Твоей милости.',
        context: 'В мечеть входят с правой ноги.',
      },
      uz_cyr: {
        title: 'Масжиди Набавийга кираётганда',
        situation: 'Масжиди Набавийга кираётганда',
        transliteration: ENTER_MOSQUE_UZ,
        translation: 'Аллоҳнинг номи билан, Аллоҳнинг Расулига салом бўлсин. Эй Аллоҳ, менга раҳматинг эшикларини оч.',
        context: 'Масжидга ўнг оёқ билан кирилади.',
      },
    },
  },
  {
    category: 'madina',
    arabic: 'السَّلَامُ عَلَيْكَ أَيُّهَا النَّبِيُّ وَرَحْمَةُ اللَّهِ وَبَرَكَاتُهُ\n' + 'السَّلَامُ عَلَيْكَ يَا رَسُولَ اللَّهِ',
    reference: '',
    translations: {
      en: {
        title: 'Greeting the Prophet ﷺ',
        situation: 'At the grave of the Prophet ﷺ',
        transliteration: 'As-salāmu ʿalayka ayyuha-n-nabiyyu wa raḥmatu-llāhi wa barakātuh.\n' + 'As-salāmu ʿalayka yā rasūla-llāh',
        translation:
          'Peace be upon you, O Prophet, and the mercy of Allah and His blessings. Peace be upon you, O Messenger of Allah.',
        context: 'Then greet Abu Bakr and Umar (may Allah be pleased with them): “As-salāmu ʿalayka yā Abā Bakr”, “As-salāmu ʿalayka yā ʿUmar”.',
      },
      ru: {
        title: 'Приветствие Пророку ﷺ',
        situation: 'У могилы Пророка ﷺ',
        transliteration: 'As-salāmu ʿalayka ayyuha-n-nabiyyu wa raḥmatu-llāhi wa barakātuh.\n' + 'As-salāmu ʿalayka yā rasūla-llāh',
        translation:
          'Мир тебе, о Пророк, милость Аллаха и Его благословения. Мир тебе, о Посланник Аллаха.',
        context: 'Затем приветствуют Абу Бакра и Умара (да будет доволен ими Аллах): «Ас-саляму ‘алейка йа Аба Бакр», «Ас-саляму ‘алейка йа ‘Умар».',
      },
      uz_cyr: {
        title: 'Пайғамбар ﷺ га салом бериш',
        situation: 'Пайғамбар ﷺ қабрлари зиёратида',
        transliteration: 'Ассаламу ъалайка айюҳан набиййу ва раҳматуллоҳи ва баракатуҳ. Ассаламу ъалайка йа Расулаллоҳ.',
        translation:
          'Сизга салом бўлсин, эй Пайғамбар, Аллоҳнинг раҳмати ва баракоти билан. Сизга салом бўлсин, эй Аллоҳнинг Расули.',
        context:
          'Сўнгра ҳазрат Абу Бакр ва ҳазрат Умар розияллоҳу анҳумога салом берилади: «Ассаламу ъалайка йа Аба Бакр», «Ассаламу ъалайка йа Умар».',
      },
    },
  },
  {
    category: 'madina',
    arabic: ENTER_MOSQUE_ARABIC,
    reference: 'Sunan Ibn Majah, Sunan an-Nasa’i',
    translations: {
      en: {
        title: 'Quba Mosque',
        situation: 'When entering Quba Mosque',
        transliteration: ENTER_MOSQUE_EN,
        translation: 'In the name of Allah, and peace be upon the Messenger of Allah. O Allah, open for me the gates of Your mercy.',
        context:
          'The Prophet ﷺ used to visit this mosque on Saturdays. A hadith in Ibn Majah and an-Nasa’i says that whoever makes wudu at home and prays in Quba Mosque has the reward of an Umrah. Pray two rak‘ahs of voluntary prayer, then make any dua you wish.',
      },
      ru: {
        title: 'Мечеть Куба',
        situation: 'При входе в мечеть Куба',
        transliteration: ENTER_MOSQUE_EN,
        translation: 'С именем Аллаха, мир посланнику Аллаха. О Аллах, открой мне врата Твоей милости.',
        context:
          'Пророк ﷺ посещал эту мечеть по субботам. В хадисе у Ибн Маджи и ан-Насаи сказано: кто совершил омовение дома и помолился в мечети Куба, тому награда умры. Совершите два раката добровольной молитвы, затем делайте любое дуа.',
      },
      uz_cyr: {
        title: 'Қубо масжиди',
        situation: 'Қубо масжидига кираётганда',
        transliteration: ENTER_MOSQUE_UZ,
        translation: 'Аллоҳнинг номи билан, Аллоҳнинг Расулига салом бўлсин. Эй Аллоҳ, менга раҳматинг эшикларини оч.',
        context:
          'Пайғамбар ﷺ шанба кунлари бу масжидга борар эдилар. Уйида таҳорат қилиб, Қубо масжидида намоз ўқиган кишига умра савоби бор, деган ҳадис Ибн Можа ва Насаийда келган. Икки ракат нафл намоз ўқилади, сўнг ўзингиз истаган дуони қилинг.',
      },
    },
  },
  {
    category: 'madina',
    arabic: 'السَّلَامُ عَلَيْكُمْ بِمَا صَبَرْتُمْ فَنِعْمَ عُقْبَى الدَّارِ',
    reference: "Ar-Ra'd 13:24; Sahih al-Bukhari, Sahih Muslim",
    translations: {
      en: {
        title: 'Visiting Mount Uhud and its martyrs',
        situation: 'Greeting the martyrs of Uhud',
        transliteration: 'As-salāmu ʿalaykum bimā ṣabartum fa-niʿma ʿuqba-d-dār',
        translation: 'Peace be upon you for what you patiently endured. How excellent is the final home!',
        context:
          'The Prophet ﷺ said of Uhud: “This is a mountain that loves us and we love it” (al-Bukhari, Muslim). The martyrs are greeted in the words of Surah ar-Ra‘d, verse 24.',
      },
      ru: {
        title: 'Посещение горы Ухуд и её шахидов',
        situation: 'Приветствие шахидам Ухуда',
        transliteration: 'As-salāmu ʿalaykum bimā ṣabartum fa-niʿma ʿuqba-d-dār',
        translation: 'Мир вам за то, что вы проявили терпение. Как прекрасна последняя обитель!',
        context:
          'Пророк ﷺ сказал об Ухуде: «Это гора, которая любит нас, и мы любим её» (аль-Бухари, Муслим). Шахидов приветствуют словами 24-го аята суры ар-Ра‘д.',
      },
      uz_cyr: {
        title: 'Уҳуд тоғи ва Уҳуд шаҳидлари зиёрати',
        situation: 'Уҳуд шаҳидларига салом бериш',
        transliteration: 'Ассаламу ъалайкум бима собартум фани’ма ъуқбад дар.',
        translation: 'Сабр қилганингиз учун сизларга салом бўлсин. Охират диёрининг оқибати нақадар яхши!',
        context:
          'Пайғамбар ﷺ Уҳуд ҳақида: «Бу тоғ бизни яхши кўради, биз ҳам уни яхши кўрамиз» деганлар (Бухорий, Муслим). Шаҳидларга Раъд сураси 24-оят маъносида салом берилади.',
      },
    },
  },
  {
    category: 'madina',
    arabic:
      'السَّلَامُ عَلَيْكُمْ دَارَ قَوْمٍ مُؤْمِنِينَ، وَأَتَاكُمْ مَا تُوعَدُونَ غَدًا مُؤَجَّلُونَ، وَإِنَّا إِنْ شَاءَ اللَّهُ بِكُمْ لَاحِقُونَ، اللَّهُمَّ اغْفِرْ لِأَهْلِ بَقِيعِ الْغَرْقَدِ',
    reference: 'Sahih Muslim',
    translations: {
      en: {
        title: "Visiting al-Baqi' cemetery",
        situation: "When entering al-Baqi' cemetery",
        transliteration:
          'As-salāmu ʿalaykum dāra qawmin muʾminīn, wa atākum mā tūʿadūna ghadan muʾajjalūn, wa innā in shāʾa-llāhu bikum lāḥiqūn. Allāhumma-ghfir li-ahli Baqīʿi-l-Gharqad',
        translation:
          'Peace be upon you, abode of believing people. What you were promised has come to you, deferred until tomorrow, and we, if Allah wills, will join you. O Allah, forgive the people of Baqi‘ al-Gharqad.',
        context: "Aisha (may Allah be pleased with her) reported that the Prophet ﷺ would go out to al-Baqi' at night and make this dua.",
      },
      ru: {
        title: 'Посещение кладбища аль-Баки',
        situation: 'При входе на кладбище аль-Баки',
        transliteration:
          'As-salāmu ʿalaykum dāra qawmin muʾminīn, wa atākum mā tūʿadūna ghadan muʾajjalūn, wa innā in shāʾa-llāhu bikum lāḥiqūn. Allāhumma-ghfir li-ahli Baqīʿi-l-Gharqad',
        translation:
          'Мир вам, обитель верующих! К вам пришло обещанное, отсроченное до завтра, и мы, если пожелает Аллах, присоединимся к вам. О Аллах, прости обитателей Баки‘ аль-Гаркад.',
        context: 'Аиша (да будет доволен ею Аллах) рассказала, что Пророк ﷺ выходил ночью на аль-Баки и делал это дуа.',
      },
      uz_cyr: {
        title: 'Бақеъ қабристонига борганда ўқиладиган дуо',
        situation: 'Бақеъ қабристонига кираётганда салом ва дуо',
        transliteration:
          'Ассаламу ъалайкум дара қавмин му’минийн, ва атакум маа туъадуна ғодан муаж-жалуун, ва инна иншаАллоҳу бикум лаҳиқуун. Аллоҳуммағфир ли аҳли Бақийъил ғарқад.',
        translation:
          'Сизларга салом бўлсин, эй мўмин қавм диёри! Сизларга ваъда қилинган нарса эртага (қиёматда) келади, у кечиктирилган. Биз ҳам, Аллоҳ хоҳласа, сизларга қўшилувчимиз. Эй Аллоҳ, Бақийъул-Ғарқад аҳлини мағфират қил.',
        context: 'Оиша розияллоҳу анҳо Пайғамбар ﷺ тунда Бақеъга чиқиб, шундай дуо қилганларини айтган.',
      },
    },
  },
  {
    category: 'madina',
    arabic: GRAVES_ARABIC,
    reference: 'Sahih Muslim',
    translations: {
      en: {
        title: 'General greeting when visiting graves',
        situation: "At the graves of Uhud, al-Baqi' or any cemetery",
        transliteration:
          'As-salāmu ʿalaykum ahla-d-diyāri mina-l-muʾminīna wa-l-muslimīn, wa innā in shāʾa-llāhu bikum lāḥiqūn, nasʾalu-llāha lanā wa lakumu-l-ʿāfiyah',
        translation:
          'Peace be upon you, people of these abodes, believers and Muslims. We, if Allah wills, will join you. We ask Allah for well-being for us and for you.',
      },
      ru: {
        title: 'Общее приветствие при посещении могил',
        situation: 'У могил Ухуда, на аль-Баки или на любом кладбище',
        transliteration:
          'As-salāmu ʿalaykum ahla-d-diyāri mina-l-muʾminīna wa-l-muslimīn, wa innā in shāʾa-llāhu bikum lāḥiqūn, nasʾalu-llāha lanā wa lakumu-l-ʿāfiyah',
        translation:
          'Мир вам, обитатели этих жилищ из числа верующих и мусульман! И мы, если пожелает Аллах, присоединимся к вам. Просим у Аллаха благополучия для нас и для вас.',
      },
      uz_cyr: {
        title: 'Қабр аҳлига умумий салом',
        situation: 'Уҳуд шаҳидлари, Бақеъ қабристони ёки бошқа қабрлар зиёратида',
        transliteration:
          'Ассаламу ъалайкум аҳлад дийари минал му’минийна вал муслимийн, ва инна иншаАллоҳу бикум лаҳиқуун, насъалуллоҳа лана ва лакумул ъафийа.',
        translation:
          'Эй мўмин ва мусулмон диёр аҳли, сизларга салом бўлсин. Биз ҳам, Аллоҳ хоҳласа, сизларга қўшиламиз. Аллоҳдан ўзимиз ва сизлар учун офият сўраймиз.',
      },
    },
  },
];

// ---------------------------------------------------------------------------

async function writeTranslations(trx: Knex.Transaction, duaId: string, translations: Record<Lang, Tr>) {
  for (const [lang, t] of Object.entries(translations) as [Lang, Tr][]) {
    await trx('dua_translations')
      .insert({
        dua_id: duaId,
        lang,
        title: t.title ?? null,
        situation: t.situation ?? null,
        transliteration: t.transliteration ?? null,
        translation: t.translation ?? null,
        context: t.context ?? null,
      })
      .onConflict(['dua_id', 'lang'])
      .merge(['title', 'situation', 'transliteration', 'translation', 'context', 'updated_at']);
  }
}

async function insertDua(trx: Knex.Transaction, s: Seed, sortOrder: number) {
  const [row] = await trx('duas')
    .insert({ category: s.category, arabic: s.arabic, reference: s.reference || null, sort_order: sortOrder })
    .returning('id');
  const duaId = typeof row === 'object' ? row.id : row;
  await writeTranslations(trx, duaId, withLatin(s.translations));
}

exports.up = async function (knex: Knex) {
  // Idempotency guard.
  const already = await knex('duas').where({ arabic: STOP.arabic, is_deleted: false }).first();
  if (already) return;

  await knex.transaction(async (trx) => {
    // Make room for the stop dua after "boarding".
    await trx('duas').where('sort_order', '>=', STOP_SORT_ORDER).increment('sort_order', 1);
    await insertDua(trx, STOP, STOP_SORT_ORDER);

    // Madina duas go after every existing dua.
    const { max } = (await trx('duas').where({ is_deleted: false }).max('sort_order as max').first()) ?? { max: 0 };
    let next = Number(max ?? 0) + 1;
    for (const s of MADINA) await insertDua(trx, s, next++);
  });
};

exports.down = async function (knex: Knex) {
  await knex.transaction(async (trx) => {
    await trx('duas')
      .where({ category: 'madina' })
      .whereIn(
        'arabic',
        MADINA.map((s) => s.arabic),
      )
      .delete();

    const stop = await trx('duas').where({ category: STOP.category, arabic: STOP.arabic }).first();
    if (stop) {
      await trx('duas').where({ id: stop.id }).delete();
      await trx('duas').where('sort_order', '>', STOP_SORT_ORDER).decrement('sort_order', 1);
    }
  });
};
