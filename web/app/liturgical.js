/**
 * liturgical.js - Calendario litúrgico católico nativo para Organizador Pastoral
 * Implementa el algoritmo de Meeus/Butcher para el cálculo exacto de la Pascua
 * y determina tiempos litúrgicos, colores, solemnidades, fiestas fijas y celebraciones propias.
 */

const LiturgicalCalendar = (() => {
  // Versículos y citas de espiritualidad dominicana y bíblica
  const VERSES = [
    { text: "Conocerán la verdad, y la verdad los hará libres.", ref: "Juan 8, 32" },
    { text: "Contemplar y dar a los demás los frutos de lo contemplado.", ref: "Santo Tomás de Aquino, O.P." },
    { text: "Si son lo que deben ser, prenderán fuego al mundo entero.", ref: "Santa Catalina de Siena, O.P." },
    { text: "No amen sólo de palabra ni de labios para afuera, sino de verdad y con obras.", ref: "1 Juan 3, 18" },
    { text: "El Señor es mi pastor, nada me faltará.", ref: "Salmo 23, 1" },
    { text: "Vayan por todo el mundo y proclamen el Evangelio a toda criatura.", ref: "Marcos 16, 15" },
    { text: "Hablar sólo con Dios o de Dios.", ref: "Regla de Santo Domingo de Guzmán" },
    { text: "Donde no hay amor, pon amor y sacarás amor.", ref: "San Juan de la Cruz" },
    { text: "Hagan todo lo que Él les diga.", ref: "Juan 2, 5" },
    { text: "El que permanece en mí y yo en él, ése da mucho fruto.", ref: "Juan 15, 5" },
    { text: "La caridad es paciente, es servicial; todo lo disculpa, todo lo espera.", ref: "1 Corintios 13, 4.7" },
    { text: "Dichosos los que trabajan por la paz, porque serán llamados hijos de Dios.", ref: "Mateo 5, 9" },
    { text: "La compasión de Martín abarcaba a todas las criaturas de Dios.", ref: "San Martín de Porres, O.P." },
    { text: "Que la paz de Cristo reine en sus corazones.", ref: "Colosenses 3, 15" }
  ];

  // Fiestas fijas principales (mes es 1..12, día 1..31)
  const FIXED_FEASTS = [
    { month: 1, day: 1, name: "Santa María, Madre de Dios", color: "Blanco", rank: "Solemnidad" },
    { month: 1, day: 6, name: "Epifanía del Señor", color: "Blanco", rank: "Solemnidad" },
    { month: 1, day: 28, name: "Santo Tomás de Aquino, presbítero y doctor (O.P.)", color: "Blanco", rank: "Memoria" },
    { month: 2, day: 2, name: "Presentación del Señor en el Templo", color: "Blanco", rank: "Fiesta" },
    { month: 3, day: 19, name: "San José, Esposo de la Virgen María", color: "Blanco", rank: "Solemnidad" },
    { month: 3, day: 25, name: "La Anunciación del Señor", color: "Blanco", rank: "Solemnidad" },
    { month: 4, day: 29, name: "Santa Catalina de Siena, virgen y doctora (O.P.)", color: "Blanco", rank: "Fiesta" },
    { month: 5, day: 1, name: "San José Obrero", color: "Blanco", rank: "Memoria" },
    { month: 5, day: 13, name: "Nuestra Señora de Fátima", color: "Blanco", rank: "Memoria" },
    { month: 5, day: 31, name: "Visitación de la Santísima Virgen María", color: "Blanco", rank: "Fiesta" },
    { month: 6, day: 24, name: "Natividad de San Juan Bautista", color: "Blanco", rank: "Solemnidad" },
    { month: 6, day: 29, name: "San Pedro y San Pablo, Apóstoles", color: "Rojo", rank: "Solemnidad" },
    { month: 8, day: 6, name: "Transfiguración del Señor", color: "Blanco", rank: "Fiesta" },
    { month: 8, day: 8, name: "Santo Domingo de Guzmán, Fundador (O.P.)", color: "Blanco", rank: "Solemnidad" },
    { month: 8, day: 15, name: "Asunción de la Santísima Virgen María", color: "Blanco", rank: "Solemnidad" },
    { month: 8, day: 22, name: "Santa María Reina", color: "Blanco", rank: "Memoria" },
    { month: 8, day: 23, name: "Santa Rosa de Lima, virgen (O.P.)", color: "Blanco", rank: "Fiesta" },
    { month: 8, day: 30, name: "Santa Rosa de Lima (Fiesta en América Latina)", color: "Blanco", rank: "Solemnidad" },
    { month: 9, day: 8, name: "Natividad de la Santísima Virgen María", color: "Blanco", rank: "Fiesta" },
    { month: 9, day: 14, name: "Exaltación de la Santa Cruz", color: "Rojo", rank: "Fiesta" },
    { month: 10, day: 7, name: "Nuestra Señora del Rosario", color: "Blanco", rank: "Memoria" },
    { month: 11, day: 1, name: "Todos los Santos", color: "Blanco", rank: "Solemnidad" },
    { month: 11, day: 2, name: "Conmemoración de todos los Fieles Difuntos", color: "Morado", rank: "Conmemoración" },
    { month: 11, day: 3, name: "San Martín de Porres, religioso (O.P.)", color: "Blanco", rank: "Fiesta" },
    { month: 12, day: 8, name: "Inmaculada Concepción de la Virgen María", color: "Blanco", rank: "Solemnidad" },
    { month: 12, day: 12, name: "Nuestra Señora de Guadalupe, Patrona de América", color: "Blanco", rank: "Solemnidad" },
    { month: 12, day: 25, name: "Natividad del Señor (Navidad)", color: "Blanco", rank: "Solemnidad" },
    { month: 12, day: 27, name: "San Juan, Apóstol y Evangelista", color: "Blanco", rank: "Fiesta" },
    { month: 12, day: 28, name: "Santos Inocentes, Mártires", color: "Rojo", rank: "Fiesta" }
  ];

  const COLOR_MAP = {
    blanco: { color: "Blanco", colorHex: "#eab308" },
    dorado: { color: "Blanco", colorHex: "#eab308" },
    rojo: { color: "Rojo", colorHex: "#dc2626" },
    morado: { color: "Morado", colorHex: "#7c3aed" },
    verde: { color: "Verde", colorHex: "#16a34a" },
    rosa: { color: "Rosa", colorHex: "#ec4899" }
  };

  function resolveColor(rawColor, fallbackColor = "Verde") {
    const key = String(rawColor || "").trim().toLowerCase();
    if (COLOR_MAP[key]) return COLOR_MAP[key];
    const fbKey = String(fallbackColor || "verde").trim().toLowerCase();
    return COLOR_MAP[fbKey] || COLOR_MAP.verde;
  }

  function normalizeCustomRank(rawRank) {
    const r = String(rawRank || "").trim().toLowerCase();
    if (r === "solemnidad") return { label: "Solemnidad", key: "solemnidad", priority: 75 };
    if (r === "fiesta") return { label: "Fiesta", key: "fiesta", priority: 52 };
    return { label: "Memoria", key: "memoria", priority: 35 };
  }

  function normalizeCustomCelebrations(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter(c => c && typeof c === "object")
      .map(c => {
        const month = parseInt(c.month, 10);
        const day = parseInt(c.day, 10);
        const name = String(c.name || "").trim();
        if (!name || !Number.isFinite(month) || !Number.isFinite(day)) return null;
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        const rankInfo = normalizeCustomRank(c.rank);
        const colorInfo = resolveColor(c.color, "Blanco");
        return {
          month,
          day,
          name,
          rank: rankInfo.label,
          rankKey: rankInfo.key,
          priority: rankInfo.priority,
          color: colorInfo.color
        };
      })
      .filter(Boolean);
  }

  /**
   * Algoritmo Meeus/Butcher para calcular Domingo de Pascua de cualquier año
   */
  function calculateEaster(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = marzo, 4 = abril
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
  }

  function addDays(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
  }

  function stripTime(d) {
    const base = d instanceof Date ? d : new Date(d || Date.now());
    const safe = Number.isNaN(base.getTime()) ? new Date() : base;
    return new Date(safe.getFullYear(), safe.getMonth(), safe.getDate());
  }

  function isSameDay(d1, d2) {
    return d1.getFullYear() === d2.getFullYear() &&
           d1.getMonth() === d2.getMonth() &&
           d1.getDate() === d2.getDate();
  }

  function diffDaysUtc(fromDate, toDate) {
    const u1 = Date.UTC(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
    const u2 = Date.UTC(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
    return Math.round((u2 - u1) / (1000 * 60 * 60 * 24));
  }

  /**
   * Calcula el 1er Domingo de Adviento para un año
   * (4 domingos antes de Navidad)
   */
  function getFirstSundayOfAdvent(year) {
    const christmas = new Date(year, 11, 25);
    const dayOfWeek = christmas.getDay(); // 0 = Domingo
    const daysToFourthSunday = dayOfWeek === 0 ? 7 : dayOfWeek;
    const fourthSunday = new Date(year, 11, 25 - daysToFourthSunday);
    return new Date(fourthSunday.getTime() - 21 * 24 * 60 * 60 * 1000);
  }

  /**
   * Obtiene la fiesta del Bautismo del Señor para el ciclo de Navidad que termina en enero
   */
  function getBaptismOfTheLord(year) {
    const epiphany = new Date(year, 0, 6);
    const dayOfWeek = epiphany.getDay();
    const daysToAdd = dayOfWeek === 0 ? 7 : (7 - dayOfWeek);
    return new Date(year, 0, 6 + daysToAdd);
  }

  /**
   * Obtiene el versículo del día (rotación determinista según día del año)
   */
  function getVerseOfTheDay(targetDate = new Date()) {
    const safe = stripTime(targetDate);
    const start = new Date(safe.getFullYear(), 0, 0);
    const dayOfYear = diffDaysUtc(start, safe);
    const index = Math.abs(dayOfYear) % VERSES.length;
    return VERSES[index];
  }

  /**
   * Calcula las fechas móviles clave para un año litúrgico
   */
  function getMovableFeasts(year) {
    const easter = calculateEaster(year);
    const ashWednesday = addDays(easter, -46);
    const palmSunday = addDays(easter, -7);
    const holyThursday = addDays(easter, -3);
    const goodFriday = addDays(easter, -2);
    const holySaturday = addDays(easter, -1);
    const divineMercy = addDays(easter, 7);
    const ascension = addDays(easter, 42); // domingo de ascensión
    const pentecost = addDays(easter, 49);
    const trinity = addDays(easter, 56);
    const corpusChristi = addDays(easter, 63);
    const sacredHeart = addDays(easter, 68);

    const firstAdvent = getFirstSundayOfAdvent(year);
    const baptismOfLord = getBaptismOfTheLord(year);
    const christTheKing = addDays(firstAdvent, -7);

    return {
      easter,
      ashWednesday,
      palmSunday,
      holyThursday,
      goodFriday,
      holySaturday,
      divineMercy,
      ascension,
      pentecost,
      trinity,
      corpusChristi,
      sacredHeart,
      firstAdvent,
      christTheKing,
      baptismOfLord
    };
  }

  function fixedFeastPriority(rank) {
    if (rank === "Solemnidad") return 80;
    if (rank === "Conmemoración") return 70;
    if (rank === "Fiesta") return 50;
    return 30;
  }

  /**
   * Determina el tiempo litúrgico, color y solemnidad para cualquier fecha dada.
   * @param {Date} date
   * @param {Object} [options]
   * @param {Array} [options.customCelebrations] - [{month, day, name, rank:'solemnidad'|'fiesta'|'memoria', color}]
   */
  function getLiturgicalInfo(date = new Date(), options = {}) {
    const current = stripTime(date);
    const year = current.getFullYear();
    const mov = getMovableFeasts(year);
    const isSunday = current.getDay() === 0;
    const monthNum = current.getMonth() + 1;
    const dayNum = current.getDate();

    const customList = normalizeCustomCelebrations(options && options.customCelebrations);

    const fixedToday = FIXED_FEASTS.find(
      f => f.month === monthNum && f.day === dayNum
    );

    const customMatches = customList.filter(c => c.month === monthNum && c.day === dayNum);
    customMatches.sort((a, b) => b.priority - a.priority);
    const customToday = customMatches[0] || null;

    let season = "Tiempo Ordinario";
    let baseColor = "Verde";
    let description = "Tiempo de crecimiento espiritual y escucha de la Palabra";
    let seasonalCandidate = {
      name: isSunday ? "Domingo del Tiempo Ordinario" : "Feria del Tiempo Ordinario",
      color: "Verde",
      rank: isSunday ? "Domingo" : "Feria",
      priority: isSunday ? 60 : 10,
      isCustom: false
    };

    const jan1 = new Date(year, 0, 1);
    const dec25 = new Date(year, 11, 25);
    const dec31 = new Date(year, 11, 31);

    // 1. Enero: Desde 1 de enero hasta Bautismo del Señor -> Tiempo de Navidad
    if (current >= jan1 && current <= mov.baptismOfLord) {
      season = "Tiempo de Navidad";
      baseColor = "Blanco";
      description = "Misterio de la Encarnación y manifestación del Salvador";
      if (isSameDay(current, mov.baptismOfLord)) {
        seasonalCandidate = {
          name: "El Bautismo del Señor (Cierre del Tiempo de Navidad)",
          color: "Blanco",
          rank: "Fiesta",
          priority: 80,
          isCustom: false
        };
      } else {
        seasonalCandidate = {
          name: isSunday ? "Domingo del Tiempo de Navidad" : "Feria del Tiempo de Navidad",
          color: "Blanco",
          rank: isSunday ? "Domingo" : "Feria",
          priority: isSunday ? 65 : 10,
          isCustom: false
        };
      }
    }
    // 2. Tiempo Ordinario (primera parte)
    else if (current > mov.baptismOfLord && current < mov.ashWednesday) {
      season = "Tiempo Ordinario";
      baseColor = "Verde";
      description = "Seguimiento diario de Jesús en su vida pública";
      seasonalCandidate = {
        name: isSunday ? "Domingo del Tiempo Ordinario" : "Feria del Tiempo Ordinario",
        color: "Verde",
        rank: isSunday ? "Domingo" : "Feria",
        priority: isSunday ? 60 : 10,
        isCustom: false
      };
    }
    // 3. Cuaresma y Semana Santa (Miércoles de Ceniza hasta Miércoles Santo)
    else if (current >= mov.ashWednesday && current < mov.holyThursday) {
      season = "Cuaresma";
      baseColor = "Morado";
      description = "Tiempo de conversión, oración, ayuno y caridad hacia la Pascua";
      if (isSameDay(current, mov.ashWednesday)) {
        seasonalCandidate = {
          name: "Miércoles de Ceniza",
          color: "Morado",
          rank: "Cuaresma",
          priority: 95,
          isCustom: false
        };
      } else if (isSameDay(current, mov.palmSunday)) {
        seasonalCandidate = {
          name: "Domingo de Ramos en la Pasión del Señor",
          color: "Rojo",
          rank: "Semana Santa",
          priority: 95,
          isCustom: false
        };
      } else if (current > mov.palmSunday && current < mov.holyThursday) {
        const holyWeekNames = { 1: "Lunes Santo", 2: "Martes Santo", 3: "Miércoles Santo" };
        seasonalCandidate = {
          name: holyWeekNames[current.getDay()] || "Feria de Semana Santa",
          color: "Morado",
          rank: "Semana Santa",
          priority: 95,
          isCustom: false
        };
      } else if (isSunday) {
        seasonalCandidate = {
          name: "Domingo de Cuaresma",
          color: "Morado",
          rank: "Domingo",
          priority: 90,
          isCustom: false
        };
      } else {
        seasonalCandidate = {
          name: "Feria de Cuaresma",
          color: "Morado",
          rank: "Feria",
          priority: 10,
          isCustom: false
        };
      }
    }
    // 4. Triduo Pascual: Jueves Santo, Viernes Santo, Sábado Santo (máxima precedencia)
    else if (current >= mov.holyThursday && current < mov.easter) {
      season = "Triduo Pascual";
      baseColor = "Blanco";
      description = "Centro del año cristiano: Pasión, Muerte y Resurrección de Cristo";
      if (isSameDay(current, mov.holyThursday)) {
        seasonalCandidate = {
          name: "Jueves Santo de la Cena del Señor",
          color: "Blanco",
          rank: "Triduo Pascual",
          priority: 100,
          isCustom: false
        };
      } else if (isSameDay(current, mov.goodFriday)) {
        baseColor = "Rojo";
        seasonalCandidate = {
          name: "Viernes Santo en la Pasión del Señor",
          color: "Rojo",
          rank: "Triduo Pascual",
          priority: 100,
          isCustom: false
        };
      } else {
        seasonalCandidate = {
          name: "Sábado Santo - Solemne Vigilia Pascual",
          color: "Blanco",
          rank: "Triduo Pascual",
          priority: 100,
          isCustom: false
        };
      }
    }
    // 5. Tiempo Pascual: Desde Domingo de Resurrección hasta Pentecostés
    else if (current >= mov.easter && current <= mov.pentecost) {
      season = "Tiempo de Pascua";
      baseColor = "Blanco";
      description = "Cincuenta días de gozo celebrando la Resurrección del Señor";
      if (isSameDay(current, mov.easter)) {
        seasonalCandidate = {
          name: "¡Domingo de Pascua de la Resurrección del Señor!",
          color: "Blanco",
          rank: "Triduo Pascual",
          priority: 100,
          isCustom: false
        };
      } else if (isSameDay(current, mov.divineMercy)) {
        seasonalCandidate = {
          name: "Domingo de la Divina Misericordia",
          color: "Blanco",
          rank: "Octava de Pascua",
          priority: 95,
          isCustom: false
        };
      } else if (current > mov.easter && current < mov.divineMercy) {
        seasonalCandidate = {
          name: "Octava de Pascua",
          color: "Blanco",
          rank: "Octava de Pascua",
          priority: 95,
          isCustom: false
        };
      } else if (isSameDay(current, mov.ascension)) {
        seasonalCandidate = {
          name: "Solemnidad de la Ascensión del Señor",
          color: "Blanco",
          rank: "Solemnidad",
          priority: 95,
          isCustom: false
        };
      } else if (isSameDay(current, mov.pentecost)) {
        baseColor = "Rojo";
        seasonalCandidate = {
          name: "Solemnidad de Pentecostés",
          color: "Rojo",
          rank: "Solemnidad",
          priority: 95,
          isCustom: false
        };
      } else if (isSunday) {
        seasonalCandidate = {
          name: "Domingo de Pascua",
          color: "Blanco",
          rank: "Domingo",
          priority: 90,
          isCustom: false
        };
      } else {
        seasonalCandidate = {
          name: "Feria de Pascua",
          color: "Blanco",
          rank: "Feria",
          priority: 10,
          isCustom: false
        };
      }
    }
    // 6. Tiempo Ordinario (segunda parte): Desde después de Pentecostés hasta antes de Adviento
    else if (current > mov.pentecost && current < mov.firstAdvent) {
      season = "Tiempo Ordinario";
      baseColor = "Verde";
      description = "Tiempo de dar testimonio, servicio y esperanza en el Reino";
      if (isSameDay(current, mov.trinity)) {
        seasonalCandidate = {
          name: "Solemnidad de la Santísima Trinidad",
          color: "Blanco",
          rank: "Solemnidad",
          priority: 85,
          isCustom: false
        };
      } else if (isSameDay(current, mov.corpusChristi)) {
        seasonalCandidate = {
          name: "Solemnidad del Santísimo Cuerpo y Sangre de Cristo (Corpus Christi)",
          color: "Blanco",
          rank: "Solemnidad",
          priority: 85,
          isCustom: false
        };
      } else if (isSameDay(current, mov.sacredHeart)) {
        seasonalCandidate = {
          name: "Solemnidad del Sagrado Corazón de Jesús",
          color: "Blanco",
          rank: "Solemnidad",
          priority: 85,
          isCustom: false
        };
      } else if (isSameDay(current, mov.christTheKing)) {
        seasonalCandidate = {
          name: "Solemnidad de Jesucristo, Rey del Universo",
          color: "Blanco",
          rank: "Solemnidad",
          priority: 85,
          isCustom: false
        };
      } else if (isSunday) {
        seasonalCandidate = {
          name: "Domingo del Tiempo Ordinario",
          color: "Verde",
          rank: "Domingo",
          priority: 60,
          isCustom: false
        };
      } else {
        seasonalCandidate = {
          name: "Feria del Tiempo Ordinario",
          color: "Verde",
          rank: "Feria",
          priority: 10,
          isCustom: false
        };
      }
    }
    // 7. Adviento: Desde 1er Domingo de Adviento hasta 24 de Diciembre
    else if (current >= mov.firstAdvent && current < dec25) {
      season = "Tiempo de Adviento";
      baseColor = "Morado";
      description = "Tiempo de alegre espera y preparación para la venida de Cristo";
      if (isSameDay(current, mov.firstAdvent)) {
        seasonalCandidate = {
          name: "1er Domingo de Adviento",
          color: "Morado",
          rank: "Domingo",
          priority: 90,
          isCustom: false
        };
      } else if (isSunday) {
        seasonalCandidate = {
          name: "Domingo de Adviento",
          color: "Morado",
          rank: "Domingo",
          priority: 90,
          isCustom: false
        };
      } else {
        seasonalCandidate = {
          name: "Feria de Adviento",
          color: "Morado",
          rank: "Feria",
          priority: 10,
          isCustom: false
        };
      }
    }
    // 8. Navidad (25 al 31 de Diciembre)
    else if (current >= dec25 && current <= dec31) {
      season = "Tiempo de Navidad";
      baseColor = "Blanco";
      description = "Gozo por el nacimiento de nuestro Salvador";
      if (isSameDay(current, dec25)) {
        seasonalCandidate = {
          name: "Natividad del Señor (Navidad)",
          color: "Blanco",
          rank: "Solemnidad",
          priority: 95,
          isCustom: false
        };
      } else if (isSunday) {
        seasonalCandidate = {
          name: "La Sagrada Familia (Octava de Navidad)",
          color: "Blanco",
          rank: "Fiesta",
          priority: 65,
          isCustom: false
        };
      } else {
        seasonalCandidate = {
          name: "Octava de Navidad",
          color: "Blanco",
          rank: "Octava de Navidad",
          priority: 20,
          isCustom: false
        };
      }
    }

    const candidates = [seasonalCandidate];

    if (fixedToday) {
      candidates.push({
        name: fixedToday.name,
        color: fixedToday.color,
        rank: fixedToday.rank,
        priority: fixedFeastPriority(fixedToday.rank),
        isCustom: false
      });
    }

    if (customToday) {
      candidates.push({
        name: customToday.name,
        color: customToday.color,
        rank: customToday.rank,
        priority: customToday.priority,
        isCustom: true
      });
    }

    candidates.sort((a, b) => b.priority - a.priority);
    const winner = candidates[0];
    const resolved = resolveColor(winner.color, baseColor);

    const upcoming = findNextCelebration(current, year, mov, customList);

    return {
      season,
      color: resolved.color,
      colorHex: resolved.colorHex,
      description,
      celebration: winner.name,
      rank: winner.rank,
      isCustom: Boolean(winner.isCustom),
      upcoming,
      verse: getVerseOfTheDay(current)
    };
  }

  function findNextCelebration(fromDate, currentYear, mov, customList = []) {
    const list = [];
    const years = [currentYear, currentYear + 1];

    years.forEach((yr, idx) => {
      const m = idx === 0 ? mov : getMovableFeasts(yr);
      const movFeasts = [
        { name: "Miércoles de Ceniza", date: m.ashWednesday, color: "Morado", priority: 95 },
        { name: "Domingo de Ramos", date: m.palmSunday, color: "Rojo", priority: 95 },
        { name: "Jueves Santo", date: m.holyThursday, color: "Blanco", priority: 100 },
        { name: "Viernes Santo", date: m.goodFriday, color: "Rojo", priority: 100 },
        { name: "Pascua de Resurrección", date: m.easter, color: "Blanco", priority: 100 },
        { name: "Domingo de la Divina Misericordia", date: m.divineMercy, color: "Blanco", priority: 95 },
        { name: "Ascensión del Señor", date: m.ascension, color: "Blanco", priority: 95 },
        { name: "Pentecostés", date: m.pentecost, color: "Rojo", priority: 95 },
        { name: "Santísima Trinidad", date: m.trinity, color: "Blanco", priority: 85 },
        { name: "Corpus Christi", date: m.corpusChristi, color: "Blanco", priority: 85 },
        { name: "Sagrado Corazón de Jesús", date: m.sacredHeart, color: "Blanco", priority: 85 },
        { name: "Jesucristo Rey del Universo", date: m.christTheKing, color: "Blanco", priority: 85 },
        { name: "1er Domingo de Adviento", date: m.firstAdvent, color: "Morado", priority: 90 }
      ];

      movFeasts.forEach(item => {
        if (item.date > fromDate) {
          list.push({
            name: item.name,
            date: item.date,
            color: item.color,
            priority: item.priority,
            daysLeft: diffDaysUtc(fromDate, item.date)
          });
        }
      });

      FIXED_FEASTS.forEach(f => {
        const d = new Date(yr, f.month - 1, f.day);
        if (d > fromDate) {
          list.push({
            name: f.name,
            date: d,
            color: f.color,
            priority: fixedFeastPriority(f.rank),
            daysLeft: diffDaysUtc(fromDate, d)
          });
        }
      });

      (customList || []).forEach(c => {
        const d = new Date(yr, c.month - 1, c.day);
        if (d.getMonth() === c.month - 1 && d.getDate() === c.day && d > fromDate) {
          list.push({
            name: c.name,
            date: d,
            color: c.color,
            priority: c.priority,
            isCustom: true,
            daysLeft: diffDaysUtc(fromDate, d)
          });
        }
      });
    });

    list.sort((a, b) => (a.daysLeft - b.daysLeft) || (b.priority - a.priority));
    if (!list[0]) return null;
    const { priority: _p, ...result } = list[0];
    return result;
  }

  return {
    getLiturgicalInfo,
    getVerseOfTheDay,
    calculateEaster,
    getMovableFeasts,
    normalizeCustomCelebrations,
    FIXED_FEASTS
  };
})();

// Si estamos en entorno Node (para pruebas)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = LiturgicalCalendar;
}
if (typeof window !== 'undefined') {
  window.LiturgicalCalendar = LiturgicalCalendar;
}
