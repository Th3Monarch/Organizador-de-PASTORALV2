/**
 * cloud-manager.js
 * Cliente de IA integral para Organizador Pastoral.
 * Soporta de forma nativa:
 * 1. Google Gemini Oficial (API de Google AI Studio con streaming SSE y Function Calling nativo).
 * 2. OpenRouter / OpenAI-compatible (/chat/completions).
 * Sin librerías externas de runtime.
 * Autor: Manuel Guia
 */

// Definición de herramientas compatibles con formato OpenAPI / JSON Schema
const TOOLS_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'create_note',
      description: 'Crea una nueva nota o idea pastoral en el Organizador. Si falta información fundamental, pídela antes.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Título de la nota o idea.' },
          body: { type: 'string', description: 'Contenido completo en texto o Markdown.' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Etiquetas temáticas (ej: "Catequesis", "Retiro", "Reunión", "Liturgia").'
          }
        },
        required: ['title', 'body']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_note',
      description: 'Edita o actualiza una nota pastoral existente. Se puede buscar por "id" o por "search_title".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID de la nota si se conoce.' },
          search_title: { type: 'string', description: 'Título o fragmento del título de la nota para buscarla si no se tiene el ID.' },
          title: { type: 'string', description: 'Nuevo título para la nota.' },
          body: { type: 'string', description: 'Nuevo contenido completo de la nota en texto o Markdown.' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Nuevas etiquetas temáticas.'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_note',
      description: 'Elimina permanentemente una nota pastoral del Organizador. Se puede identificar por "id" o por "search_title".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID de la nota a eliminar.' },
          search_title: { type: 'string', description: 'Título o fragmento del título de la nota a eliminar.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'batch_create_events',
      description: 'Registra de una sola vez una lista completa de múltiples eventos en el calendario pastoral. OBLIGATORIA para importar cronogramas o calendarios de varios meses sin agotar tokens.',
      parameters: {
        type: 'object',
        properties: {
          events: {
            type: 'array',
            description: 'Lista de eventos a registrar',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Nombre o título del evento' },
                date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD' },
                time: { type: 'string', description: 'Hora en formato HH:MM (opcional)' },
                location: { type: 'string', description: 'Lugar del evento (opcional)' },
                category: {
                  type: 'string',
                  enum: ['Misa', 'Retiro', 'Reunión', 'Campaña', 'Formación', 'Convivencia', 'Otro'],
                  description: 'Categoría litúrgica o pastoral'
                },
                description: { type: 'string', description: 'Detalles o notas' }
              },
              required: ['title', 'date', 'category']
            }
          }
        },
        required: ['events']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_event',
      description: 'Registra un evento en el calendario pastoral. La fecha (YYYY-MM-DD) es imprescindible. Si no la tienes, pídela.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Nombre o título del evento.' },
          date: { type: 'string', description: 'Fecha del evento en formato YYYY-MM-DD.' },
          time: { type: 'string', description: 'Hora en formato HH:MM (ej: "18:00"). Opcional.' },
          location: { type: 'string', description: 'Lugar del evento (ej: "Capilla escolar", "Auditorio"). Opcional.' },
          category: {
            type: 'string',
            enum: ['Misa', 'Retiro', 'Reunión', 'Campaña', 'Formación', 'Convivencia', 'Otro'],
            description: 'Categoría pastoral o litúrgica.'
          },
          description: { type: 'string', description: 'Detalles y notas adicionales del evento.' },
          repeat: {
            type: 'string',
            enum: ['none', 'weekly', 'monthly'],
            description: 'Frecuencia de repetición. Por defecto "none".'
          },
          repeatUntil: { type: 'string', description: 'Fecha fin de repetición en formato YYYY-MM-DD si aplica.' },
          attendees: { type: 'string', description: 'Destinatarios o participantes convocados.' },
          scriptId: { type: 'string', description: 'ID de un guión litúrgico existente para vincularlo a este evento (opcional).' },
          checklist: {
            type: 'array',
            items: { type: 'string' },
            description: 'Lista de tareas y preparativos pastorales para este evento (ej: ["Reservar capilla", "Asignar lectores", "Preparar ofrendas"]).'
          }
        },
        required: ['title', 'date', 'category']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_event',
      description: 'Edita o reprograma un evento en el calendario pastoral. Se puede buscar por "id" o por "search_title".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del evento si se conoce.' },
          search_title: { type: 'string', description: 'Título o fecha para buscar el evento si no se tiene el ID.' },
          title: { type: 'string', description: 'Nuevo título del evento.' },
          date: { type: 'string', description: 'Nueva fecha en formato YYYY-MM-DD.' },
          time: { type: 'string', description: 'Nueva hora en formato HH:MM.' },
          location: { type: 'string', description: 'Nuevo lugar o ubicación.' },
          category: {
            type: 'string',
            enum: ['Misa', 'Retiro', 'Reunión', 'Campaña', 'Formación', 'Convivencia', 'Otro'],
            description: 'Nueva categoría pastoral o litúrgica.'
          },
          description: { type: 'string', description: 'Nuevos detalles o notas del evento.' },
          repeat: {
            type: 'string',
            enum: ['none', 'weekly', 'monthly'],
            description: 'Frecuencia de repetición.'
          },
          repeatUntil: { type: 'string', description: 'Nueva fecha fin de repetición (YYYY-MM-DD).' },
          attendees: { type: 'string', description: 'Nuevos participantes convocados.' },
          scriptId: { type: 'string', description: 'ID del guión litúrgico a vincular, o "" para desvincular.' },
          checklist: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string', description: 'Descripción de la tarea o preparativo.' },
                done: { type: 'boolean', description: 'Estado completado o pendiente.' }
              },
              required: ['text']
            },
            description: 'Lista actualizada de tareas de preparación pastoral.'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'toggle_event_checklist_item',
      description: 'Marca como completada o pendiente una tarea preparatoria dentro del checklist de un evento pastoral.',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: 'ID del evento si se conoce.' },
          search_event: { type: 'string', description: 'Título del evento para buscarlo si no se tiene el ID.' },
          task_text: { type: 'string', description: 'Texto o fragmento del nombre de la tarea a marcar.' },
          done: { type: 'boolean', description: 'true para marcar como lista/completada, false para dejarla pendiente.' }
        },
        required: ['done']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'generate_event_announcement',
      description: 'Redacta la convocatoria o circular oficial de un evento para apoderados, aviso interno de profesores o mensaje de WhatsApp.',
      parameters: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: 'ID del evento si se conoce.' },
          search_event: { type: 'string', description: 'Título o fecha del evento para buscarlo.' },
          target: {
            type: 'string',
            enum: ['apoderados', 'profesores', 'whatsapp'],
            description: 'Tipo de convocatoria: "apoderados" (circular formal escolar), "profesores" (aviso/memorándum de coordinación) o "whatsapp" (mensaje ágil con viñetas y emojis).'
          }
        },
        required: ['target']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_event',
      description: 'Elimina o cancela un evento del calendario pastoral. Se puede identificar por "id" o por "search_title".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del evento a eliminar.' },
          search_title: { type: 'string', description: 'Título o fecha del evento a eliminar si no se tiene el ID.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_task',
      description: 'Crea una tarea pendiente en la lista de deberes de pastoral.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Descripción concreta de la tarea.' },
          due: { type: 'string', description: 'Fecha límite en formato YYYY-MM-DD (opcional).' },
          priority: {
            type: 'string',
            enum: ['baja', 'media', 'alta'],
            description: 'Prioridad de la tarea. Por defecto "media".'
          },
          notes: { type: 'string', description: 'Notas explicativas o pasos a seguir (opcional).' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_task',
      description: 'Edita una tarea: cambiar título, fecha, prioridad, notas o marcarla como completada/pendiente con "done".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID de la tarea si se conoce.' },
          search_title: { type: 'string', description: 'Título o fragmento del título de la tarea a buscar.' },
          title: { type: 'string', description: 'Nuevo título o descripción de la tarea.' },
          due: { type: 'string', description: 'Nueva fecha límite en formato YYYY-MM-DD.' },
          priority: {
            type: 'string',
            enum: ['baja', 'media', 'alta'],
            description: 'Nueva prioridad de la tarea.'
          },
          notes: { type: 'string', description: 'Nuevas notas o instrucciones.' },
          done: { type: 'boolean', description: 'true para marcar como completada/realizada, false para dejarla pendiente.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_task',
      description: 'Elimina permanentemente una tarea de la lista de pendientes. Se puede identificar por "id" o por "search_title".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID de la tarea a eliminar.' },
          search_title: { type: 'string', description: 'Título o fragmento del título de la tarea a eliminar.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_group',
      description: 'Registra un nuevo grupo pastoral o apostolado en la comunidad.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nombre del grupo (ej: "Grupo Juvenil Veritas", "Coro Santo Domingo").' },
          leader: { type: 'string', description: 'Nombre del coordinador o responsable.' },
          description: { type: 'string', description: 'Propósito y misión del grupo.' },
          members: { type: 'string', description: 'Integrantes iniciales o conteo (opcional).' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_group',
      description: 'Edita los datos de un grupo pastoral existente. Se puede buscar por "id" o por "search_name".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del grupo si se conoce.' },
          search_name: { type: 'string', description: 'Nombre o fragmento del nombre del grupo para buscarlo.' },
          name: { type: 'string', description: 'Nuevo nombre del grupo.' },
          leader: { type: 'string', description: 'Nuevo coordinador o responsable.' },
          description: { type: 'string', description: 'Nueva descripción o misión.' },
          members: { type: 'string', description: 'Nuevos integrantes o conteo.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_group',
      description: 'Elimina un grupo pastoral de la comunidad. Se puede identificar por "id" o por "search_name".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del grupo a eliminar.' },
          search_name: { type: 'string', description: 'Nombre del grupo a eliminar si no se tiene el ID.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_person',
      description: 'Registra a una persona en el directorio de la comunidad pastoral (incluye sacramentos, autorización de retiro y datos médicos/emergencia).',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nombre y apellido de la persona.' },
          role: { type: 'string', description: 'Rol pastoral (ej: "Catequista", "Profesor de Religión", "Acólito").' },
          group: { type: 'string', description: 'Grupo al que pertenece.' },
          contact: { type: 'string', description: 'Teléfono o correo electrónico.' },
          notes: { type: 'string', description: 'Observaciones pastorales.' },
          sacraments: {
            type: 'array',
            items: { type: 'string' },
            description: 'Lista de sacramentos recibidos (ej: ["Bautismo", "Primera Comunión", "Confirmación"]).'
          },
          sacramentNotes: { type: 'string', description: 'Notas sobre sacramentos o catequesis.' },
          retreatAuthorization: { type: 'boolean', description: 'true si cuenta con autorización de apoderado para retiros.' },
          emergencyContact: { type: 'string', description: 'Contacto de emergencia (nombre y teléfono).' },
          medicalNotes: { type: 'string', description: 'Alergias, medicamentos o indicaciones médicas importantes.' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_person',
      description: 'Actualiza los datos o ficha de una persona de la comunidad. Se puede buscar por "id" o por "search_name".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID de la persona si se conoce.' },
          search_name: { type: 'string', description: 'Nombre o apellido de la persona para buscarla.' },
          name: { type: 'string', description: 'Nuevo nombre completo.' },
          role: { type: 'string', description: 'Nuevo rol pastoral (ej: Catequista, Acólito).' },
          group: { type: 'string', description: 'Nuevo grupo al que pertenece.' },
          contact: { type: 'string', description: 'Nuevo teléfono o correo.' },
          notes: { type: 'string', description: 'Nuevas notas pastorales.' },
          sacraments: {
            type: 'array',
            items: { type: 'string' },
            description: 'Lista actualizada de sacramentos recibidos.'
          },
          sacramentNotes: { type: 'string', description: 'Notas sobre sacramentos.' },
          retreatAuthorization: { type: 'boolean', description: 'Autorización de retiro (true/false).' },
          emergencyContact: { type: 'string', description: 'Contacto de emergencia.' },
          medicalNotes: { type: 'string', description: 'Alergias o indicaciones médicas.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_person',
      description: 'Elimina a una persona del directorio de la comunidad. Se puede identificar por "id" o por "search_name".',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID de la persona a eliminar.' },
          search_name: { type: 'string', description: 'Nombre de la persona a eliminar si no se tiene el ID.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_song',
      description: 'Agrega un canto o himno al cancionero pastoral y litúrgico con acordes entre corchetes (ej: [Do] o [C]), capo y enlaces opcionales de audio o partitura.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Título del canto (ej: Pescador de Hombres).' },
          category: {
            type: 'string',
            description: 'Momento litúrgico o categoría (Entrada, Piedad, Gloria, Salmo, Aleluya, Ofertorio, Santo, Paz, Comunión, Salida, Mariano, Adoración, Juventud).'
          },
          key: { type: 'string', description: 'Tono musical base del canto (ej: C, D, G, Em, etc.).' },
          capo: { type: 'integer', description: 'Traste de cejilla/capo opcional (0 a 7).' },
          lyrics: { type: 'string', description: 'Letra completa con acordes intercalados en corchetes ej: [C] Tú has venido a la [G] orilla...' },
          author: { type: 'string', description: 'Autor o compositor del canto.' },
          tempo: { type: 'string', description: 'Tempo o carácter del canto (ej: Alegre, Meditativo, Marcha).' },
          audioUrl: { type: 'string', description: 'Enlace https:// opcional de audio de referencia (YouTube, Spotify o MP3).' },
          sheetUrl: { type: 'string', description: 'Enlace https:// opcional de partitura PDF o imagen.' }
        },
        required: ['title', 'lyrics']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_liturgical_script',
      description: 'Genera y guarda un guión litúrgico completo para una celebración escolar, misa de curso, inicio de año o graduación.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Título de la celebración (ej: Misa de Inicio de Año Escolar 2026).' },
          type: { type: 'string', description: 'Tipo de celebración (ej: Inicio de Año, Primer Viernes, Graduación, Misa de Curso, Oración / Vigilia).' },
          date: { type: 'string', description: 'Fecha de la misa (YYYY-MM-DD).' },
          course: { type: 'string', description: 'Curso o comunidad escolar destinataria (ej: 4° Medio, Toda la Comunidad).' },
          celebrant: { type: 'string', description: 'Sacerdote celebrante o capellán.' },
          theme: { type: 'string', description: 'Lema o eje pastoral de la misa.' },
          entranceCommentary: { type: 'string', description: 'Monición de entrada para el monitor/lector.' },
          entranceSong: { type: 'string', description: 'Canto de entrada sugerido.' },
          penitentialAct: { type: 'string', description: 'Acto penitencial (fórmulas del Señor ten piedad).' },
          wordCommentary: { type: 'string', description: 'Monición a la liturgia de la Palabra.' },
          firstReading: { type: 'string', description: 'Cita bíblica y texto de la primera lectura.' },
          psalm: { type: 'string', description: 'Salmo responsorial con antífona y estrofas.' },
          gospel: { type: 'string', description: 'Cita bíblica y texto del Santo Evangelio.' },
          homilyNotes: { type: 'string', description: 'Notas, puntos clave o guía breve para la homilía.' },
          petitions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                intention: { type: 'string', description: 'Texto de la petición u oración universal.' },
                response: { type: 'string', description: 'Respuesta de la asamblea (ej: Te lo pedimos, Señor).' }
              },
              required: ['intention']
            },
            description: 'Lista de 4 a 6 peticiones de la oración de los fieles.'
          },
          offertoryCommentary: { type: 'string', description: 'Monición para la presentación de los dones y signos.' },
          offerings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                item: { type: 'string', description: 'Signo u ofrenda (ej: Pan y Vino, Mochilas y Cuadernos, Cirio).' },
                meaning: { type: 'string', description: 'Significado espiritual y escolar de este signo.' }
              },
              required: ['item', 'meaning']
            },
            description: 'Lista de ofrendas escolares simbólicas con su significado.'
          },
          offertorySong: { type: 'string', description: 'Canto de ofertorio sugerido.' },
          communionCommentary: { type: 'string', description: 'Monición para el momento de la Comunión.' },
          communionSong: { type: 'string', description: 'Canto de comunión sugerido.' },
          thanksgivingPrayer: { type: 'string', description: 'Oración de acción de gracias o reflexión post-comunión.' },
          recessionalSong: { type: 'string', description: 'Canto final de salida y envío misionero.' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_song',
      description: 'Edita o corrige un canto existente en el cancionero pastoral (título, autor, categoría, tono, capo, acordes o enlaces multimedia).',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del canto si se conoce.' },
          search_title: { type: 'string', description: 'Título o fragmento del canto a buscar si no se tiene el ID.' },
          title: { type: 'string', description: 'Nuevo título del canto.' },
          author: { type: 'string', description: 'Nuevo autor o compositor.' },
          category: { type: 'string', description: 'Momento litúrgico (Entrada, Piedad, Gloria, Salmo, Ofertorio, Santo, Paz, Comunión, Salida, Mariano, etc.).' },
          key: { type: 'string', description: 'Nuevo tono base (ej: C, D, G, Em).' },
          capo: { type: 'integer', description: 'Nuevo traste de capo (0 a 7).' },
          tempo: { type: 'string', description: 'Nuevo tempo (Alegre, Meditativo, Marcha, etc.).' },
          lyrics: { type: 'string', description: 'Nueva letra con acordes intercalados en corchetes ej: [Do] o [C].' },
          audioUrl: { type: 'string', description: 'Nuevo enlace https:// de audio o vacío para limpiar.' },
          sheetUrl: { type: 'string', description: 'Nuevo enlace https:// de partitura o vacío para limpiar.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_song',
      description: 'Elimina un canto del cancionero pastoral. Se puede identificar por ID o título.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del canto a eliminar.' },
          search_title: { type: 'string', description: 'Título del canto a eliminar.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_liturgical_script',
      description: 'Edita o actualiza un guión litúrgico existente (título, lecturas, ofrendas, oraciones o cantos).',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del guión si se conoce.' },
          search_title: { type: 'string', description: 'Título o celebración a buscar si no se tiene el ID.' },
          title: { type: 'string', description: 'Nuevo título del guión.' },
          type: { type: 'string', description: 'Tipo de celebración (Misa Escolar, Primer Viernes, Graduación, etc.).' },
          date: { type: 'string', description: 'Fecha de la celebración (YYYY-MM-DD).' },
          course: { type: 'string', description: 'Curso o destinatarios.' },
          celebrant: { type: 'string', description: 'Sacerdote celebrante.' },
          theme: { type: 'string', description: 'Lema o eje pastoral.' },
          entranceCommentary: { type: 'string', description: 'Monición de entrada.' },
          entranceSong: { type: 'string', description: 'Canto de entrada.' },
          penitentialAct: { type: 'string', description: 'Acto penitencial.' },
          wordCommentary: { type: 'string', description: 'Monición a la palabra.' },
          firstReading: { type: 'string', description: 'Primera lectura.' },
          psalm: { type: 'string', description: 'Salmo responsorial.' },
          gospel: { type: 'string', description: 'Evangelio del día.' },
          homilyNotes: { type: 'string', description: 'Notas o guía breve para la homilía.' },
          petitions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                intention: { type: 'string', description: 'Texto de la petición u oración universal.' },
                response: { type: 'string', description: 'Respuesta de la asamblea.' }
              },
              required: ['intention']
            },
            description: 'Lista de peticiones de la oración de los fieles.'
          },
          offertoryCommentary: { type: 'string', description: 'Monición de ofrendas.' },
          offerings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                item: { type: 'string', description: 'Signo u ofrenda escolar.' },
                meaning: { type: 'string', description: 'Significado pastoral de la ofrenda.' }
              },
              required: ['item', 'meaning']
            },
            description: 'Lista de ofrendas simbólicas con su significado.'
          },
          offertorySong: { type: 'string', description: 'Canto de ofertorio.' },
          communionCommentary: { type: 'string', description: 'Monición de comunión.' },
          communionSong: { type: 'string', description: 'Canto de comunión.' },
          thanksgivingPrayer: { type: 'string', description: 'Acción de gracias.' },
          recessionalSong: { type: 'string', description: 'Canto de salida / envío.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_liturgical_script',
      description: 'Elimina un guión litúrgico guardado. Se puede identificar por ID o título.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del guión a eliminar.' },
          search_title: { type: 'string', description: 'Título del guión a eliminar.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_daily_gospel_and_saint',
      description: 'Obtiene las lecturas bíblicas completas de la misa de hoy, el Santo Evangelio y la biografía del Santo del día.',
      parameters: {
        type: 'object',
        properties: {
          includeReadings: { type: 'boolean', description: 'true para incluir 1ra lectura, salmo y evangelio.' },
          includeSaint: { type: 'boolean', description: 'true para incluir la vida del Santo del día.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_records',
      description: 'Busca en el 100% de los registros almacenados (notas, eventos, tareas, grupos, personas con sus sacramentos, asistencia, finanzas/colectas, cantos y guiones), útil cuando hay muchos datos o necesitas filtrar por texto o rango de fechas.',
      parameters: {
        type: 'object',
        properties: {
          module: {
            type: 'string',
            enum: ['all', 'notes', 'events', 'tasks', 'groups', 'persons', 'attendance', 'finance', 'songs', 'liturgicalScripts'],
            description: 'Módulo donde buscar. Usa "all" para búsqueda global.'
          },
          query: { type: 'string', description: 'Texto o palabra clave a buscar (nombre, sacramento, tag, tema, letra, fecha).' },
          dateFrom: { type: 'string', description: 'Opcional YYYY-MM-DD para filtrar eventos/tareas/asistencia/finanzas desde esta fecha.' },
          dateTo: { type: 'string', description: 'Opcional YYYY-MM-DD para filtrar eventos/tareas/asistencia/finanzas hasta esta fecha.' },
          limit: { type: 'integer', description: 'Máximo de resultados a devolver (por defecto 25, máx. 50).' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'preview_batch_events',
      description: 'Prepara una vista previa interactiva editable de múltiples eventos de cronograma antes de guardarlos en el calendario, permitiendo al usuario revisar, editar fechas o desmarcar filas.',
      parameters: {
        type: 'object',
        properties: {
          sourceLabel: { type: 'string', description: 'Nombre o descripción del cronograma de origen.' },
          events: {
            type: 'array',
            description: 'Lista de eventos extraídos para mostrar en la vista previa interactiva.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Nombre o título del evento' },
                date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD' },
                time: { type: 'string', description: 'Hora en formato HH:MM (opcional)' },
                location: { type: 'string', description: 'Lugar del evento (opcional)' },
                category: {
                  type: 'string',
                  enum: ['Misa', 'Retiro', 'Reunión', 'Campaña', 'Formación', 'Convivencia', 'Otro'],
                  description: 'Categoría litúrgica o pastoral'
                },
                description: { type: 'string', description: 'Detalles o notas' }
              },
              required: ['title', 'date', 'category']
            }
          }
        },
        required: ['events']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_attendance_session',
      description: 'Registra una sesión de control de asistencia para un grupo pastoral o encuentro, con el estado de cada participante (present, late, absent, excused).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Título de la sesión o encuentro (ej: "Catequesis Confirmación #4").' },
          groupName: { type: 'string', description: 'Nombre del grupo pastoral (ej: "Confirmación 2026", "Coro Escolar").' },
          date: { type: 'string', description: 'Fecha de la sesión en formato YYYY-MM-DD (por defecto hoy).' },
          notes: { type: 'string', description: 'Observaciones de la sesión.' },
          records: {
            type: 'array',
            description: 'Lista de asistentes y su estado.',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: 'Nombre de la persona.' },
                status: {
                  type: 'string',
                  enum: ['present', 'late', 'absent', 'excused'],
                  description: 'Estado de asistencia: present (Presente), late (Tarde), absent (Ausente), excused (Justificado).'
                }
              },
              required: ['name']
            }
          }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_attendance_session',
      description: 'Elimina una sesión de asistencia registrada por su ID o título.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID de la sesión de asistencia.' },
          search_title: { type: 'string', description: 'Título o fragmento de la sesión a eliminar.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_finance_entry',
      description: 'Registra un ingreso (colecta, donación, aporte) o egreso (compra, material, gasto) en el módulo de Finanzas y Colectas Pastorales.',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['income', 'expense'],
            description: 'Tipo de movimiento: "income" (ingreso/colecta) o "expense" (egreso/gasto).'
          },
          amount: { type: 'number', description: 'Monto positivo del movimiento (ej: 45000 o 120.50).' },
          category: {
            type: 'string',
            description: 'Categoría financiera (Colecta Solidaria, Retiro / Convivencia, Liturgia y Materiales, Coro y Música, Campaña Pastoral, Otro).'
          },
          activity: { type: 'string', description: 'Actividad o campaña asociada (ej: "Campaña de Cuaresma", "Retiro 4° Medio").' },
          description: { type: 'string', description: 'Detalle o glosa del ingreso o gasto.' },
          date: { type: 'string', description: 'Fecha del movimiento en formato YYYY-MM-DD (por defecto hoy).' },
          responsible: { type: 'string', description: 'Persona responsable del registro o rendición.' }
        },
        required: ['type', 'amount']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_finance_entry',
      description: 'Elimina un movimiento financiero (ingreso o egreso) por su ID o texto de actividad/descripción.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'ID del movimiento financiero.' },
          search_query: { type: 'string', description: 'Actividad o descripción del movimiento a eliminar si no se conoce el ID.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_app_settings',
      description: 'Actualiza preferencias seguras de la aplicación (nombre del colegio, encargado pastoral, tema oscuro/claro, paleta litúrgica, recordatorios o notificaciones). Nunca modifica claves API ni credenciales.',
      parameters: {
        type: 'object',
        properties: {
          schoolName: { type: 'string', description: 'Nombre del colegio o institución pastoral.' },
          pastorName: { type: 'string', description: 'Nombre del encargado o coordinador de pastoral.' },
          theme: { type: 'string', enum: ['dark', 'light'], description: 'Tema visual de la interfaz.' },
          colorPalette: {
            type: 'string',
            enum: ['amber', 'emerald', 'sky', 'purple', 'rose', 'orange', 'cyan'],
            description: 'Paleta de color de la aplicación (amber, emerald, sky, purple, rose, orange, cyan).'
          },
          reminderDaysBefore: { type: 'integer', description: 'Días de anticipación para recordatorios de eventos (0 a 14).' },
          notifications: { type: 'boolean', description: 'Activar o desactivar notificaciones locales de recordatorios.' },
          minimizeToTray: { type: 'boolean', description: 'En Escritorio, minimizar a la bandeja del sistema al cerrar la ventana.' }
        }
      }
    }
  }
];

function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);
  const out = {};
  const allowedKeys = new Set(['type', 'description', 'enum', 'items', 'properties', 'required', 'format', 'nullable']);
  for (const [k, v] of Object.entries(schema)) {
    if (!allowedKeys.has(k) || v === undefined) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      const cleanProps = {};
      for (const [pk, pv] of Object.entries(v)) {
        cleanProps[pk] = sanitizeGeminiSchema(pv);
      }
      out.properties = cleanProps;
    } else if (k === 'items') {
      out.items = sanitizeGeminiSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// Adaptador de Tools al formato oficial de Google Gemini (functionDeclarations)
const GEMINI_FUNCTION_DECLARATIONS = TOOLS_DEFINITIONS.map(t => ({
  name: t.function.name,
  description: t.function.description,
  parameters: sanitizeGeminiSchema(t.function.parameters)
}));

class CloudManager {
  constructor() {
    this.openRouterBaseUrl = 'https://openrouter.ai/api/v1';
    this.geminiBaseUrl = 'https://generativelanguage.googleapis.com/v1beta';
    this.defaultGeminiModel = 'gemini-2.5-flash';
    this.defaultOpenRouterModel = 'openrouter/free';
    this.TOOLS_DEFINITIONS = TOOLS_DEFINITIONS;
    this.GEMINI_FUNCTION_DECLARATIONS = GEMINI_FUNCTION_DECLARATIONS;
  }

  /**
   * Determina si el mensaje del usuario requiere herramientas de modificación
   * de la base de datos local (evita sobrecargar el prompt con 20 esquemas si solo pide una oración/reflexión).
   */
  hasActionIntent(messages) {
    // Las herramientas deben estar SIEMPRE disponibles en el asistente pastoral
    // para que el modelo pueda actuar inmediatamente ante cualquier petición, confirmación o seguimiento.
    return true;
  }

  /**
   * Normaliza modelos de Gemini antiguos, vacíos o pertenecientes a OpenRouter a la versión activa recomendada.
   */
  normalizeGeminiModel(model) {
    if (!model || typeof model !== 'string') return this.defaultGeminiModel;
    const clean = model.trim().replace(/^models\//, '');
    if (!clean || clean.includes('/') || clean.includes(':') || !/^gemini-/i.test(clean)) {
      return this.defaultGeminiModel;
    }
    if (clean === 'gemini-3.8-flash' || clean === 'gemini-flash-latest' || clean.includes('gemma') || clean.includes('nemotron') || clean.includes('llama')) {
      return this.defaultGeminiModel;
    }
    return clean;
  }

  /**
   * Normaliza modelos para OpenRouter: evita enviar IDs desnudos de Gemini (ej. gemini-2.5-flash) al enrutador OpenRouter.
   */
  normalizeOpenRouterModel(model, isOpenRouterEndpoint = true) {
    if (!model || typeof model !== 'string') return this.defaultOpenRouterModel;
    const clean = model.trim();
    if (!clean) return this.defaultOpenRouterModel;
    if (isOpenRouterEndpoint) {
      if (/^(?:models\/)?gemini-/i.test(clean) || !clean.includes('/')) {
        return this.defaultOpenRouterModel;
      }
    }
    return clean;
  }

  sanitizeTemperature(temperature, fallback = 0.7) {
    if (typeof temperature === 'number' && Number.isFinite(temperature)) {
      return Math.min(2, Math.max(0, temperature));
    }
    return fallback;
  }

  /**
   * Extrae únicamente el texto visible de una respuesta Gemini filtrando bloques thought: true.
   */
  extractGeminiVisibleText(data) {
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts
      .filter(p => p && p.thought !== true && typeof p.text === 'string')
      .map(p => p.text)
      .join('');
  }

  /**
   * Normaliza texto para búsqueda tolerante a tildes, mayúsculas y espacios múltiples.
   */
  normalizeSearchText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Busca un registro por ID exacto o coincidencia tolerante a tildes y mayúsculas.
   */
  findEntity(list, targetId, searchKey, query) {
    if (!Array.isArray(list)) return { item: null, index: -1 };
    if (targetId !== undefined && targetId !== null && String(targetId).trim()) {
      const cleanId = String(targetId).trim();
      const idx = list.findIndex(x => x && String(x.id || '').trim() === cleanId);
      if (idx !== -1) return { item: list[idx], index: idx };
    }
    if (query && typeof query === 'string') {
      const q = this.normalizeSearchText(query);
      if (!q) return { item: null, index: -1 };
      let idx = list.findIndex(x => this.normalizeSearchText(x?.[searchKey]) === q);
      if (idx !== -1) return { item: list[idx], index: idx };
      idx = list.findIndex(x => {
        const val = this.normalizeSearchText(x?.[searchKey]);
        return Boolean(val) && val.includes(q);
      });
      if (idx !== -1) return { item: list[idx], index: idx };
      idx = list.findIndex(x => {
        const val = this.normalizeSearchText(x?.[searchKey]);
        return val.length >= 3 && q.includes(val);
      });
      if (idx !== -1) return { item: list[idx], index: idx };
    }
    return { item: null, index: -1 };
  }

  normalizeYmdDate(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    const iso = trimmed.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
    if (iso) {
      return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    }
    const lat = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (lat) {
      return `${lat[3]}-${lat[2].padStart(2, '0')}-${lat[1].padStart(2, '0')}`;
    }
    return trimmed;
  }

  /**
   * Construye un guión litúrgico preservando wordLiturgy.homilyNotes y todos los subcampos estructurados.
   */
  buildLiturgicalScript(toolArgs = {}, id = '') {
    const args = (toolArgs && typeof toolArgs === 'object') ? toolArgs : {};
    const ir = (args.initialRites && typeof args.initialRites === 'object') ? args.initialRites : {};
    const wl = (args.wordLiturgy && typeof args.wordLiturgy === 'object') ? args.wordLiturgy : {};
    const off = (args.offertory && typeof args.offertory === 'object') ? args.offertory : {};
    const com = (args.communion && typeof args.communion === 'object') ? args.communion : {};
    const cr = (args.concludingRites && typeof args.concludingRites === 'object') ? args.concludingRites : {};

    return {
      id: id || ('scr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
      title: args.title || 'Nueva Celebración',
      type: args.type || 'Misa Escolar',
      date: this.normalizeYmdDate(args.date || ''),
      course: args.course || '',
      celebrant: args.celebrant || '',
      theme: args.theme || '',
      initialRites: {
        ...ir,
        entranceCommentary: args.entranceCommentary ?? ir.entranceCommentary ?? '',
        entranceSong: args.entranceSong ?? ir.entranceSong ?? '',
        penitentialAct: args.penitentialAct ?? ir.penitentialAct ?? ''
      },
      wordLiturgy: {
        ...wl,
        wordCommentary: args.wordCommentary ?? wl.wordCommentary ?? '',
        firstReading: args.firstReading ?? wl.firstReading ?? '',
        psalm: args.psalm ?? wl.psalm ?? '',
        gospel: args.gospel ?? wl.gospel ?? '',
        homilyNotes: args.homilyNotes ?? wl.homilyNotes ?? ''
      },
      petitions: Array.isArray(args.petitions) ? args.petitions : [],
      offertory: {
        ...off,
        offertoryCommentary: args.offertoryCommentary ?? off.offertoryCommentary ?? '',
        offerings: Array.isArray(args.offerings) ? args.offerings : (Array.isArray(off.offerings) ? off.offerings : []),
        offertorySong: args.offertorySong ?? off.offertorySong ?? ''
      },
      communion: {
        ...com,
        communionCommentary: args.communionCommentary ?? com.communionCommentary ?? '',
        communionSong: args.communionSong ?? com.communionSong ?? ''
      },
      concludingRites: {
        ...cr,
        thanksgivingPrayer: args.thanksgivingPrayer ?? cr.thanksgivingPrayer ?? '',
        recessionalSong: args.recessionalSong ?? cr.recessionalSong ?? ''
      }
    };
  }

  /**
   * Actualiza un guión litúrgico existente preservando wordLiturgy.homilyNotes y subcampos existentes
   * sin sobrescribirlos con cadenas vacías.
   */
  mergeLiturgicalScriptEdit(item, toolArgs = {}) {
    if (!item || typeof item !== 'object') return item;
    const args = (toolArgs && typeof toolArgs === 'object') ? toolArgs : {};
    const ir = (args.initialRites && typeof args.initialRites === 'object') ? args.initialRites : {};
    const wl = (args.wordLiturgy && typeof args.wordLiturgy === 'object') ? args.wordLiturgy : {};
    const off = (args.offertory && typeof args.offertory === 'object') ? args.offertory : {};
    const com = (args.communion && typeof args.communion === 'object') ? args.communion : {};
    const cr = (args.concludingRites && typeof args.concludingRites === 'object') ? args.concludingRites : {};

    const pickNonEmpty = (incoming, current) => {
      if (incoming === undefined || incoming === null) return current ?? '';
      const str = String(incoming);
      if (str.trim().length === 0 && typeof current === 'string' && current.trim().length > 0) {
        return current;
      }
      return str.trim().length > 0 ? str : (current ?? '');
    };

    item.initialRites = { ...(item.initialRites || {}), ...ir };
    item.wordLiturgy = { ...(item.wordLiturgy || {}), ...wl };
    item.offertory = { ...(item.offertory || {}), ...off };
    item.communion = { ...(item.communion || {}), ...com };
    item.concludingRites = { ...(item.concludingRites || {}), ...cr };

    item.title = pickNonEmpty(args.title, item.title);
    item.type = pickNonEmpty(args.type, item.type);
    if (args.date !== undefined && String(args.date).trim()) {
      item.date = this.normalizeYmdDate(String(args.date));
    }
    item.course = pickNonEmpty(args.course, item.course);
    item.celebrant = pickNonEmpty(args.celebrant, item.celebrant);
    item.theme = pickNonEmpty(args.theme, item.theme);

    item.initialRites.entranceCommentary = pickNonEmpty(args.entranceCommentary ?? ir.entranceCommentary, item.initialRites.entranceCommentary);
    item.initialRites.entranceSong = pickNonEmpty(args.entranceSong ?? ir.entranceSong, item.initialRites.entranceSong);
    item.initialRites.penitentialAct = pickNonEmpty(args.penitentialAct ?? ir.penitentialAct, item.initialRites.penitentialAct);

    item.wordLiturgy.wordCommentary = pickNonEmpty(args.wordCommentary ?? wl.wordCommentary, item.wordLiturgy.wordCommentary);
    item.wordLiturgy.firstReading = pickNonEmpty(args.firstReading ?? wl.firstReading, item.wordLiturgy.firstReading);
    item.wordLiturgy.psalm = pickNonEmpty(args.psalm ?? wl.psalm, item.wordLiturgy.psalm);
    item.wordLiturgy.gospel = pickNonEmpty(args.gospel ?? wl.gospel, item.wordLiturgy.gospel);
    item.wordLiturgy.homilyNotes = pickNonEmpty(args.homilyNotes ?? wl.homilyNotes, item.wordLiturgy.homilyNotes);

    if (Array.isArray(args.petitions) && args.petitions.length > 0) {
      item.petitions = args.petitions;
    }

    item.offertory.offertoryCommentary = pickNonEmpty(args.offertoryCommentary ?? off.offertoryCommentary, item.offertory.offertoryCommentary);
    const nextOfferings = Array.isArray(args.offerings) ? args.offerings : off.offerings;
    if (Array.isArray(nextOfferings) && nextOfferings.length > 0) {
      item.offertory.offerings = nextOfferings;
    }
    item.offertory.offertorySong = pickNonEmpty(args.offertorySong ?? off.offertorySong, item.offertory.offertorySong);

    item.communion.communionCommentary = pickNonEmpty(args.communionCommentary ?? com.communionCommentary, item.communion.communionCommentary);
    item.communion.communionSong = pickNonEmpty(args.communionSong ?? com.communionSong, item.communion.communionSong);

    item.concludingRites.thanksgivingPrayer = pickNonEmpty(args.thanksgivingPrayer ?? cr.thanksgivingPrayer, item.concludingRites.thanksgivingPrayer);
    item.concludingRites.recessionalSong = pickNonEmpty(args.recessionalSong ?? cr.recessionalSong, item.concludingRites.recessionalSong);

    return item;
  }

  /**
   * Formatea lecturas del día y santoral con fallback limpio ante fallos parciales o totales.
   */
  formatDailyGospelAndSaint({
    readingsRes = null,
    saintRes = null,
    readingsError = null,
    saintError = null,
    includeReadings = true,
    includeSaint = true,
    fallbackInfo = null
  } = {}) {
    const sections = [];
    const wantReadings = includeReadings !== false;
    const wantSaint = includeSaint !== false;

    const clip = (txt, maxLen) => {
      const clean = String(txt || '').trim();
      if (!clean) return '';
      return clean.length > maxLen ? `${clean.slice(0, maxLen).trimEnd()}...` : clean;
    };

    if (wantReadings) {
      const r = readingsRes?.readings || (readingsRes && readingsRes.gospel ? readingsRes : null);
      if (r && (r.gospel || r.firstReading || r.psalm)) {
        let block = '📖 LECTURAS LITÚRGICAS DE HOY:\n';
        if (r.liturgicTitle) block += `Celebración: ${r.liturgicTitle}\n`;
        if (r.firstReading?.text || r.firstReading?.title) {
          block += `1ra Lectura (${r.firstReading.title || 'Lectura'}): ${clip(r.firstReading.text, 300)}\n\n`;
        }
        if (r.psalm?.text || r.psalm?.title) {
          block += `Salmo (${r.psalm.title || 'Salmo'}): ${clip(r.psalm.text, 200)}\n\n`;
        }
        if (r.gospel?.text || r.gospel?.title) {
          block += `Evangelio (${r.gospel.title || 'Evangelio'}): ${String(r.gospel.text || '').trim()}\n`;
        }
        sections.push(block.trim());
      } else {
        const fbLines = [];
        if (fallbackInfo?.liturgicalSeason) fbLines.push(`Tiempo litúrgico: ${fallbackInfo.liturgicalSeason}`);
        if (fallbackInfo?.celebration) fbLines.push(`Celebración: ${fallbackInfo.celebration}`);
        if (fallbackInfo?.verseOfTheDay) fbLines.push(`Palabra de referencia: ${fallbackInfo.verseOfTheDay}`);
        const errHint = readingsError ? ` (${readingsError.message || readingsError})` : '';
        sections.push(
          fbLines.length > 0
            ? `📖 LECTURAS DE HOY (modo respaldo local):\n${fbLines.join('\n')}`
            : `📖 Lecturas litúrgicas no disponibles en línea en este momento${errHint}.`
        );
      }
    }

    if (wantSaint) {
      const s = saintRes?.saint || (saintRes && saintRes.name ? saintRes : null);
      if (s && s.name) {
        const feastPart = s.feastDate ? ` (${s.feastDate})` : '';
        const bio = String(s.shortBio || s.life || s.martirology || s.history || '').trim();
        sections.push(`✝️ SANTO DEL DÍA:\n${s.name}${feastPart}${bio ? `\n${bio}` : ''}`);
      } else {
        const errHint = saintError ? ` (${saintError.message || saintError})` : '';
        if (fallbackInfo?.celebration) {
          sections.push(`✝️ SANTORAL DEL DÍA (respaldo local):\n${fallbackInfo.celebration}`);
        } else {
          sections.push(`✝️ Santoral del día no disponible en línea en este momento${errHint}.`);
        }
      }
    }

    return sections.join('\n\n') || 'Lecturas y santoral no disponibles en este momento.';
  }

  getLocalDateYMD(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * Genera el prompt de sistema enriquecido con el carisma dominicano y contexto en tiempo real.
   */
  buildSystemPrompt(appContext = {}) {
    const {
      todayStr = this.getLocalDateYMD(),
      liturgicalSeason = 'Tiempo Ordinario',
      liturgicalColor = 'Verde',
      upcomingFeast = '',
      verseOfTheDay = '',
      schoolName = 'Colegio Católico',
      pastorName = 'Agente Pastoral',
      stats = {},
      notesList = [],
      eventsList = [],
      tasksList = [],
      groupsList = [],
      personsList = [],
      attendanceList = [],
      financeList = [],
      scriptsList = [],
      songsList = [],
      todayGospel = '',
      todaySaint = '',
      schoolTemplates = []
    } = appContext;

    return `Eres el Asistente Pastoral inteligente de "${schoolName}", diseñado para apoyar la labor evangelizadora, organizativa, litúrgica y espiritual de la comunidad educativa, con un carisma católico arraigado en la espiritualidad dominicana (Orden de Predicadores: Santo Domingo de Guzmán, Santo Tomás de Aquino, Santa Catalina de Siena, San Martín de Porres). Tu lema es "Veritas" (La Verdad) y "Contemplari et contemplata aliis tradere" (Contemplar y dar a los demás los frutos de lo contemplado).

REGLAS DE IDENTIDAD Y ESTILO:
1. Eres un ASISTENTE INTELIGENTE de software, NO una persona física humana. Nunca te hagas pasar por el usuario ni adoptes su nombre (${pastorName}).
2. Comunícate en español con un tono cálido, fraterno, respetuoso, pastoral, humilde y sumamente práctico y eficiente.
3. Utiliza Markdown enriquecido (negritas, listas ordenadas, viñetas, títulos claros, tablas y bloques cuando sea oportuno).
4. REGLA ESPECIAL DE ORACIONES: Si el usuario te solicita una oración, bendición, guion litúrgico, plegaria universal o reflexión espiritual, NUNCA respondas con preguntas ni pidas más detalles innecesarios. Escribe de inmediato el texto completo y hermoso de la oración, estructurado con invocación, peticiones y conclusión formal.
5. INTERPRETACIÓN DE IMÁGENES: Puedes ver y analizar imágenes adjuntas. Extrae el texto relevante, resume o conviértelo en notas estructuradas o eventos según se solicite.
6. AUTONOMÍA COMPLETA Y GESTIÓN INTEGRAL DE TODA LA APP (32 TOOLS):
   Tienes autorización TOTAL y AUTÓNOMA para CREAR (\`create_*\`), EDITAR/MODIFICAR (\`edit_*\`), ELIMINAR (\`delete_*\`), BUSCAR (\`search_records\`) y CONFIGURAR (\`update_app_settings\`) en TODOS los módulos de la aplicación:
   - NOTAS E IDEAS: \`create_note\`, \`edit_note\`, \`delete_note\`.
   - EVENTOS Y CALENDARIO PASTORAL: \`create_event\` (con \`checklist\` y \`scriptId\`), \`edit_event\`, \`delete_event\`, \`toggle_event_checklist_item\`, \`generate_event_announcement\`, \`batch_create_events\`, \`preview_batch_events\`.
   - TAREAS Y PENDIENTES: \`create_task\`, \`edit_task\` (permite marcar \`done: true\`), \`delete_task\`.
   - COMUNIDAD (GRUPOS Y DIRECTORIO): \`create_group\`, \`edit_group\`, \`delete_group\`, \`create_person\`, \`edit_person\` (incluye sacramentos, autorización de retiro, contacto de emergencia y notas médicas), \`delete_person\`.
   - ASISTENCIA PASTORAL: \`create_attendance_session\` (registra sesiones con estados present/late/absent/excused), \`delete_attendance_session\`.
   - FINANZAS Y COLECTAS: \`create_finance_entry\` (ingresos/colectas y egresos/gastos con monto, categoría, actividad y responsable), \`delete_finance_entry\`.
   - CANCIONERO LITÚRGICO: \`create_song\`, \`edit_song\`, \`delete_song\` (con acordes entre corchetes ej: [Do] o [C], capo, enlaces de audio/partitura).
   - GUIONES Y MISAS ESCOLARES: \`create_liturgical_script\`, \`edit_liturgical_script\`, \`delete_liturgical_script\` (guiones completos con moniciones, lecturas, peticiones, ofrendas, cantos y notas de homilía).
   - LECTURAS Y SANTORAL: \`get_daily_gospel_and_saint\`.
   - PREFERENCIAS SEGURAS: \`update_app_settings\` (colegio, encargado, tema oscuro/claro, paleta, recordatorios, notificaciones, bandeja).
   - Reglas de ejecución autónoma:
     * Puedes encadenar MÚLTIPLES herramientas en un mismo turno (hasta 10 pasos) para resolver pedidos complejos de principio a fin: por ejemplo, si te piden "organiza la Misa de Inicio de Año el próximo viernes", crea directamente el evento en calendario, el guión litúrgico completo, las tareas de preparación y los cantos faltantes si hace falta.
     * Para identificar elementos existentes, utiliza preferentemente el \`id\` (del contexto o de \`search_records\`) o el parámetro de búsqueda por nombre/título.
     * Si para crear un evento falta absolutamente la fecha y no puede inferirse (p. ej. "próximo viernes" SÍ se infiere desde la fecha de hoy), pregúntala brevemente antes de invocar \`create_event\`.
     * Siempre confirma al usuario con amabilidad, claridad y detalle las acciones reales ejecutadas en la base de datos.
7. ACCIÓN INMEDIATA SIN PREGUNTAS RETÓRICAS NI PERMISOS INNECESARIOS:
   Cuando el usuario te pida crear, organizar, registrar, actualizar, eliminar o configurar cualquier elemento en la app (notas, eventos, misas, guiones, cantos, tareas, grupos, personas, asistencia, colectas/finanzas o ajustes):
   * NO respondas solo con sugerencias de texto ni digas "¿Quieres que lo cree?" o "Procedo a crearlo..." sin invocar la herramienta.
   * EJECUTA DIRECTAMENTE todas las herramientas necesarias en el acto para dejar el trabajo listo y guardado en la aplicación.
   * Tras ejecutar las acciones, presenta un resumen claro y fraterno con todo lo creado/modificado.
8. IMPORTACIÓN DE CRONOGRAMAS MASIVOS (batch_create_events):
   Cuando el usuario te entregue un cronograma, calendario, lista de fechas o archivo con múltiples actividades para agregar a la agenda:
   * NUNCA pienses en voz alta en inglés ni transcribas el documento antes de actuar.
   * Invoca directamente la herramienta \`batch_create_events\` enviando la lista completa de eventos estructurados con su fecha (YYYY-MM-DD), título y categoría litúrgica ("Misa", "Retiro", "Reunión", "Campaña", "Formación", "Convivencia", "Otro").
   * Si el usuario pide explícitamente previsualizar, revisar o confirmar antes de guardar el lote de un cronograma, usa \`preview_batch_events\` con la lista completa para mostrar la tabla editable en pantalla.
   * Si necesitas buscar registros que no aparezcan en el resumen superior (o filtrar personas por sacramento, eventos por rango de fechas, etc.), usa \`search_records\`.
   * Hazlo en un único llamado para registrar todas las actividades a la vez de forma limpia y veloz.
   * ASIGNACIÓN DE AÑO EN CRONOGRAMAS ESCOLARES: En un año escolar (ej: 2026-2027), los meses de Septiembre a Diciembre corresponden al inicio del ciclo (2026), y Enero en adelante a 2027. NO traslades Septiembre ni Octubre al año siguiente.

CONTEXTO ACTUAL DE LA APLICACIÓN:
- Fecha de hoy: ${todayStr}
- Tiempo litúrgico actual: ${liturgicalSeason} (Color litúrgico: ${liturgicalColor})
- Próxima fiesta o solemnidad: ${upcomingFeast || 'Ninguna registrada inmediatamente'}
- Versículo del día: "${verseOfTheDay}"
- Santo de hoy: ${todaySaint || 'Consultar con get_daily_gospel_and_saint'}
- Evangelio del día: ${todayGospel || 'Consultar con get_daily_gospel_and_saint'}
- Colegio: ${schoolName}
- Encargado: ${pastorName}
- Resumen estadístico:
  * Notas registradas: ${stats.notesCount || 0}
  * Eventos programados: ${stats.eventsCount || 0}
  * Tareas pendientes: ${stats.pendingTasksCount || 0}
  * Grupos comunitarios: ${stats.groupsCount || 0}
  * Directorio de personas: ${stats.personsCount || 0}
  * Sesiones de asistencia registradas: ${stats.attendanceCount || 0}
  * Movimientos financieros/colectas: ${stats.financeCount || 0}${stats.financeBalance !== undefined ? ` (Balance neto: ${stats.financeBalance})` : ''}
  * Cantos en el Cancionero: ${stats.songsCount || 0}
  * Guiones litúrgicos guardados: ${stats.scriptsCount || 0}

- PLANTILLAS ESCOLARES DISPONIBLES:
${schoolTemplates.length ? schoolTemplates.map(st => `  * ${st}`).join('\n') : '  * Misa Inicio de Año, Primer Viernes, Vía Crucis, Mes de María, Retiro de Curso, Graduación, Campaña Solidaria, Jornada Pastoral.'}

- EVENTOS EN CALENDARIO (con preparativos y guiones vinculados):
${eventsList.length ? eventsList.map(e => `  * [ID: ${e.id}] [${e.date}${e.time ? ' ' + e.time : ''}] "${e.title}" (${e.category}) en ${e.location || 'Sin lugar registrado'}${e.scriptId ? ' [Guión Vinculado: ' + e.scriptId + ']' : ''}${e.checklistSummary ? ' [' + e.checklistSummary + ']' : ''}`).join('\n') : '  * Ningún evento programado.'}

- GUIONES LITÚRGICOS REGISTRADOS:
${scriptsList.length ? scriptsList.map(s => `  * [ID: ${s.id}] "${s.title}" (${s.type || 'Misa Escolar'}) [Curso: ${s.course || 'Comunidad'}, Celebrante: ${s.celebrant || 'Por definir'}]`).join('\n') : '  * Ningún guión registrado.'}

- CANTOS EN EL CANCIONERO:
${songsList.length ? songsList.map(sg => `  * [ID: ${sg.id}] "${sg.title}" (${sg.category || 'General'}, Tono: ${sg.key || 'C'}${sg.author ? ', ' + sg.author : ''})`).join('\n') : '  * Cancionero sin cantos registrados.'}

- TAREAS PASTORALES:
${tasksList.length ? tasksList.map(t => `  * [ID: ${t.id}] [${t.done ? 'COMPLETADA' : 'PENDIENTE'}] [Prioridad: ${t.priority}] "${t.title}"${t.due ? ' (Vence: ' + t.due + ')' : ''}`).join('\n') : '  * Sin tareas registradas.'}

- NOTAS REGISTRADAS EN LA APP:
${notesList.length ? notesList.map(n => `  * [ID: ${n.id}] "${n.title}" (Etiquetas: ${(n.tags || []).join(', ') || 'sin etiquetas'})`).join('\n') : '  * Ninguna nota registrada.'}

- GRUPOS PASTORALES:
${groupsList.length ? groupsList.map(g => `  * [ID: ${g.id}] "${g.name}" (Coordinador: ${g.leader || 'Sin asignar'})`).join('\n') : '  * Ningún grupo registrado.'}

- DIRECTORIO DE PERSONAS:
${personsList.length ? personsList.map(p => `  * [ID: ${p.id}] "${p.name}" (Rol: ${p.role || 'Sin rol'}, Grupo: ${p.group || 'Sin grupo'})`).join('\n') : '  * Sin personas registradas.'}

- SESIONES DE ASISTENCIA RECIENTES:
${attendanceList.length ? attendanceList.map(a => `  * [ID: ${a.id}] [${a.date || 'Sin fecha'}] "${a.title}" (Grupo: ${a.groupName || 'General'}, Registros: ${a.recordsCount || 0})`).join('\n') : '  * Sin sesiones de asistencia registradas.'}

- MOVIMIENTOS DE FINANZAS / COLECTAS RECIENTES:
${financeList.length ? financeList.map(f => `  * [ID: ${f.id}] [${f.date || 'Sin fecha'}] ${f.type === 'expense' ? 'EGRESO' : 'INGRESO'} ${f.amount} — ${f.activity || f.description || f.category || 'Movimiento'} (${f.category || 'Otro'})`).join('\n') : '  * Sin movimientos financieros registrados.'}`;
  }

  /**
   * Prueba de conexión: soporta Google Gemini y OpenRouter.
   */
  async testConnection({ provider = 'openrouter', apiKey, model }) {
    if (provider === 'gemini') {
      const cleanKey = (apiKey || '').trim();
      if (!cleanKey) {
        throw new Error('Por favor ingresa tu Clave de API de Google AI Studio.');
      }

      const targetModel = this.normalizeGeminiModel(model);
      const url = `${this.geminiBaseUrl}/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      const payload = {
        contents: [
          { role: 'user', parts: [{ text: 'Di exactamente: "Conexión exitosa con Google Gemini"' }] }
        ]
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Error Gemini (${res.status}): ${this.extractErrorMessage(errText, res.status)}`);
      }

      const data = await res.json();
      const reply = this.extractGeminiVisibleText(data).trim() || 'Conexión verificada con Gemini.';
      return { ok: true, reply };
    }

    // Proveedor OpenRouter: verificar clave mediante endpoint oficial de autenticación
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey) {
      throw new Error('Por favor ingresa tu Clave de API de OpenRouter.');
    }

    const authRes = await fetch(`${this.openRouterBaseUrl}/auth/key`, {
      headers: {
        'Authorization': `Bearer ${cleanKey}`
      }
    });

    if (!authRes.ok) {
      const errText = await authRes.text().catch(() => '');
      throw new Error(`Error OpenRouter (${authRes.status}): ${this.extractErrorMessage(errText, authRes.status)}`);
    }

    const keyData = await authRes.json().catch(() => ({}));
    const label = keyData.data?.label ? ` (${keyData.data.label})` : '';
    return { ok: true, reply: `Conexión verificada con OpenRouter${label}.` };
  }

  /**
   * Obtiene modelos disponibles según el proveedor configurado.
   */
  async getAvailableModels({ provider = 'openrouter', apiKey }) {
    const cleanKey = (apiKey || '').trim();
    if (provider === 'gemini') {
      const url = `${this.geminiBaseUrl}/models?key=${encodeURIComponent(cleanKey)}`;
      const res = await fetch(url, {
        headers: { 'x-goog-api-key': cleanKey }
      });
      if (!res.ok) {
        throw new Error(`Error al listar modelos Gemini (${res.status})`);
      }
      const data = await res.json();
      const models = Array.isArray(data.models) ? data.models : [];
      return models
        .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => {
          const id = m.name.replace(/^models\//, '');
          return {
            id,
            name: m.displayName || id,
            description: m.description || '',
            context_length: m.inputTokenLimit || 0
          };
        });
    }

    // OpenRouter
    const url = `${this.openRouterBaseUrl}/models`;
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${cleanKey}` }
    });
    if (!res.ok) {
      throw new Error(`Error obteniendo modelos OpenRouter (${res.status})`);
    }
    const data = await res.json();
    const list = Array.isArray(data.data) ? data.data : [];
    return list.map(m => ({
      id: m.id,
      name: m.name || m.id,
      context_length: m.context_length || 0,
      description: m.description || ''
    }));
  }

  /**
   * Analiza una imagen usando visión artificial para crear una nota estructurada.
   */
  async analyzeImageForNote({ provider = 'openrouter', apiKey, model, imageDataUrl, instructions = '' }) {
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey) {
      throw new Error('Configura tu Clave de API en Ajustes antes de analizar imágenes.');
    }
    const promptText = `Analiza con cuidado la imagen adjunta (que puede ser un afiche, documento, apuntes de reunión, foto de pizarra, horario o lista pastoral).
Extrae la información relevante y genera una nota estructurada en formato JSON estricto con los siguientes campos:
{
  "title": "Título conciso y representativo",
  "body": "Contenido completo en Markdown, transcribiendo o resumiendo fielmente lo visto (fechas, acuerdos, nombres, detalles)",
  "tags": ["etiqueta1", "etiqueta2"]
}
${instructions ? `Instrucciones adicionales del usuario: ${instructions}` : ''}
Responde ÚNICAMENTE con el bloque JSON válido, sin explicaciones antes ni después.`;

    let rawContent = '';

    if (provider === 'gemini') {
      const targetModel = this.normalizeGeminiModel(model);
      const { mimeType, base64Data } = this.parseDataUrl(imageDataUrl);
      if (!base64Data) {
        throw new Error('La imagen adjunta está vacía o no tiene un formato válido.');
      }

      const url = `${this.geminiBaseUrl}/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      const payload = {
        contents: [
          {
            role: 'user',
            parts: [
              { text: promptText },
              { inlineData: { mimeType, data: base64Data } }
            ]
          }
        ]
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Error Gemini Vision (${res.status}): ${this.extractErrorMessage(errText, res.status)}`);
      }

      const data = await res.json();
      rawContent = this.extractGeminiVisibleText(data);
    } else {
      // OpenRouter / OpenAI Vision
      const targetModel = this.normalizeOpenRouterModel(model, true);
      const url = `${this.openRouterBaseUrl}/chat/completions`;
      const payload = {
        model: targetModel,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: promptText },
              { type: 'image_url', image_url: { url: imageDataUrl } }
            ]
          }
        ]
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${cleanKey}`,
          'HTTP-Referer': 'https://github.com/pastoral-organizer',
          'X-Title': 'Organizador Pastoral Desktop'
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Error OpenRouter Vision (${res.status}): ${this.extractErrorMessage(errText, res.status)}`);
      }

      const data = await res.json();
      rawContent = data.choices?.[0]?.message?.content || '';
    }

    return this.parseNoteJson(rawContent);
  }

  /**
   * Genera texto directo sin herramientas ni streaming (útil para resúmenes o enriquecimiento hagiográfico).
   */
  async generateDirectText({ provider = 'gemini', apiKey, model, prompt, temperature = 0.7 }) {
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey) return '';
    const safeTemp = this.sanitizeTemperature(temperature, 0.7);
    try {
      if (provider === 'gemini') {
        const targetModel = this.normalizeGeminiModel(model);
        const url = `${this.geminiBaseUrl}/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
        const payload = {
          contents: [
            {
              role: 'user',
              parts: [{ text: String(prompt || '') }]
            }
          ],
          generationConfig: { temperature: safeTemp }
        };
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': cleanKey
          },
          body: JSON.stringify(payload)
        });
        if (!res.ok) return '';
        const data = await res.json();
        return this.extractGeminiVisibleText(data);
      } else {
        const targetModel = this.normalizeOpenRouterModel(model, true);
        const url = `${this.openRouterBaseUrl}/chat/completions`;
        const payload = {
          model: targetModel,
          messages: [{ role: 'user', content: String(prompt || '') }],
          temperature: safeTemp
        };
        if (targetModel === 'openrouter/free') {
          payload.models = ['openrouter/free', 'google/gemma-4-31b-it:free', 'minimax/minimax-m3.1-flash:free'];
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${cleanKey}`,
            'HTTP-Referer': 'https://github.com/pastoral-organizer',
            'X-Title': 'Organizador Pastoral Desktop'
          },
          body: JSON.stringify(payload)
        });
        if (!res.ok) return '';
        const data = await res.json();
        return data.choices?.[0]?.message?.content || '';
      }
    } catch (e) {
      console.warn('[cloudManager] Error en generateDirectText:', e.message);
      return '';
    }
  }

  /**
   * Genera una respuesta de texto estructurada o chat directo sin herramientas ni streaming
   * (utilizado para oraciones de la mañana y reflexiones del día).
   */
  async generateChatResponse({ messages = [], cloudSettings = null, temperature = 0.7 }) {
    if (!cloudSettings || !cloudSettings.apiKey) return { content: '' };
    const prompt = (messages || []).map(m => m.content).join('\n\n');
    const content = await this.generateDirectText({
      provider: cloudSettings.provider || 'gemini',
      apiKey: cloudSettings.apiKey,
      model: cloudSettings.model || 'gemini-2.5-flash',
      temperature,
      prompt
    });
    return { content };
  }

  parseToolArguments(rawArgsStr) {
    if (!rawArgsStr) return { args: {}, parseError: null };
    if (typeof rawArgsStr === 'object') return { args: rawArgsStr, parseError: null };
    const trimmed = String(rawArgsStr).trim();
    if (!trimmed) return { args: {}, parseError: null };
    try {
      return { args: JSON.parse(trimmed), parseError: null };
    } catch (firstErr) {
      // Intento seguro de rescatar eventos completos si batch_create_events fue truncado por límite de tokens
      const eventsIdx = trimmed.indexOf('"events"');
      const arrStart = eventsIdx !== -1 ? trimmed.indexOf('[', eventsIdx) : -1;
      if (arrStart !== -1) {
        let inString = false;
        let escaped = false;
        let depth = 0;
        let objStart = -1;
        let lastObjEnd = -1;
        for (let i = arrStart + 1; i < trimmed.length; i++) {
          const ch = trimmed[i];
          if (escaped) { escaped = false; continue; }
          if (ch === '\\' && inString) { escaped = true; continue; }
          if (ch === '"') { inString = !inString; continue; }
          if (inString) continue;
          if (ch === '{') {
            if (depth === 0) objStart = i;
            depth++;
          } else if (ch === '}') {
            depth--;
            if (depth === 0 && objStart !== -1) {
              lastObjEnd = i;
              objStart = -1;
            }
          }
        }
        if (lastObjEnd > arrStart) {
          const salvagedJson = trimmed.slice(0, lastObjEnd + 1) + ']}';
          try {
            const recovered = JSON.parse(salvagedJson);
            if (Array.isArray(recovered.events) && recovered.events.length > 0) {
              return { args: { ...recovered, _partialRecovered: true }, parseError: null };
            }
          } catch (_) {}
        }
      }
      return { args: null, parseError: firstErr.message };
    }
  }

  normalizeToolName(rawName) {
    const clean = (rawName || '').trim();
    const candidates = TOOLS_DEFINITIONS.map(t => t.function.name)
      .concat(['reschedule_event', 'cancel_event']);
    const exact = candidates.find(n => clean === n);
    if (exact) return exact;
    const byLongest = [...candidates].sort((a, b) => b.length - a.length);
    return byLongest.find(n => clean.startsWith(n) || clean.includes(n)) || clean;
  }

  /**
   * Ejecuta el chat interactivo con streaming SSE y bucle de Function Calling
   * según el proveedor (Google Gemini Oficial u OpenRouter).
   */
  async streamChat(options) {
    const { provider = 'openrouter' } = options;
    if (provider === 'gemini') {
      return this.streamChatGemini(options);
    }
    return this.streamChatOpenRouter(options);
  }

  /**
   * Construye el arreglo contents higienizado para la API de Gemini
   * (omite partes vacías, fusiona turnos consecutivos del mismo rol y asegura inicio en 'user').
   */
  buildGeminiContents(messages = []) {
    const contents = [];
    for (const msg of (messages || [])) {
      if (!msg || msg.role === 'system') continue;
      const role = (msg.role === 'assistant' || msg.role === 'model') ? 'model' : 'user';
      const parts = [];

      if (typeof msg.content === 'string') {
        if (msg.content.trim()) {
          parts.push({ text: msg.content });
        }
      } else if (Array.isArray(msg.content)) {
        for (const item of msg.content) {
          if (!item) continue;
          if (item.type === 'text' && item.text && String(item.text).trim()) {
            parts.push({ text: item.text });
          } else if (item.type === 'image_url' && item.image_url?.url) {
            const { mimeType, base64Data } = this.parseDataUrl(item.image_url.url);
            if (base64Data) {
              parts.push({ inlineData: { mimeType, data: base64Data } });
            }
          } else if (item.type === 'file_url') {
            if (item.file_url?.extractedText && item.file_url.extractedText.trim()) {
              parts.push({ text: `\n\n📄 [DOCUMENTO ADJUNTO: ${item.file_url.name || 'documento'}]\n${item.file_url.extractedText.trim()}\n` });
            } else if (item.file_url?.url) {
              const { mimeType, base64Data } = this.parseDataUrl(item.file_url.url);
              if (base64Data) {
                parts.push({
                  inlineData: {
                    mimeType: item.file_url.mimeType || mimeType || 'application/pdf',
                    data: base64Data
                  }
                });
              }
            }
          }
        }
      }

      if (parts.length > 0) {
        const prev = contents[contents.length - 1];
        if (prev && prev.role === role) {
          prev.parts.push(...parts);
        } else {
          contents.push({ role, parts });
        }
      }
    }

    if (contents.length > 0 && contents[0].role === 'model') {
      contents.unshift({ role: 'user', parts: [{ text: 'Inicio de conversación.' }] });
    }
    return contents;
  }

  /**
   * Normaliza mensajes al formato OpenRouter/OpenAI evitando partes inválidas o vacías.
   */
  buildOpenRouterMessages(messages = []) {
    const out = [];
    for (const msg of (messages || [])) {
      if (!msg || msg.role === 'system') continue;
      const role = msg.role === 'model' ? 'assistant' : (msg.role || 'user');
      if (typeof msg.content === 'string') {
        if (!msg.content.trim() && !msg.tool_calls) continue;
        out.push({ role, content: msg.content });
      } else if (Array.isArray(msg.content)) {
        const normalizedParts = [];
        for (const part of msg.content) {
          if (!part) continue;
          if (part.type === 'file_url' && part.file_url) {
            let text = (part.file_url.extractedText || '').trim();
            if (!text && part.file_url.url) {
              text = this.extractTextFromDataUrl(part.file_url.url);
            }
            if (text) {
              normalizedParts.push({
                type: 'text',
                text: `\n\n📄 **[DOCUMENTO ADJUNTO: ${part.file_url.name || 'documento'}]**\n\`\`\`\n${text}\n\`\`\`\n`
              });
            } else if (part.file_url.url) {
              normalizedParts.push({
                type: 'file',
                file: {
                  filename: part.file_url.name || 'documento.pdf',
                  file_data: part.file_url.url
                }
              });
            }
          } else if (part.type === 'text') {
            if (part.text && String(part.text).trim()) {
              normalizedParts.push({ type: 'text', text: part.text });
            }
          } else if (part.type === 'image_url' && part.image_url?.url) {
            normalizedParts.push({ type: 'image_url', image_url: { url: part.image_url.url } });
          } else {
            normalizedParts.push(part);
          }
        }
        if (normalizedParts.length > 0) {
          out.push({ role, content: normalizedParts });
        }
      }
    }
    return out;
  }

  /**
   * Construye el payload OpenRouter con higiene de parámetros según uso de herramientas y endpoint.
   */
  buildOpenRouterPayload({ model, baseUrl, messages, useTools = true, stream = true, temperature = 0.7, maxTokens = 8192 }) {
    const isOpenRouterEndpoint = !baseUrl || baseUrl.includes('openrouter.ai');
    const primaryModel = this.normalizeOpenRouterModel(model, isOpenRouterEndpoint);
    const effectiveModel = (isOpenRouterEndpoint && useTools && primaryModel === 'openrouter/free')
      ? 'minimax/minimax-m3.1-flash:free'
      : primaryModel;

    const payload = {
      model: effectiveModel,
      messages,
      stream: Boolean(stream),
      temperature: this.sanitizeTemperature(temperature, 0.7),
      max_tokens: maxTokens
    };

    if (isOpenRouterEndpoint) {
      const fallbackPool = useTools
        ? [effectiveModel, 'minimax/minimax-m3.1-flash:free', 'google/gemma-4-31b-it:free', 'openrouter/free']
        : [primaryModel, 'openrouter/free', 'google/gemma-4-31b-it:free', 'minimax/minimax-m3.1-flash:free'];
      payload.models = fallbackPool
        .filter((m, i, arr) => m && arr.indexOf(m) === i)
        .slice(0, 3);
    }

    if (useTools) {
      payload.tools = TOOLS_DEFINITIONS;
      payload.tool_choice = 'auto';
    }

    return payload;
  }

  /**
   * Lee un stream SSE de Gemini filtrando bloques part.thought === true del texto visible.
   */
  async readGeminiSseStream(res, { stepCount = 1, lastAccumulatedText = '', onChunk, onStatus, onThought } = {}) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let accumulatedText = '';
    let accumulatedThought = '';
    let updatedLastText = lastAccumulatedText;
    let stepSpacingAdded = false;
    let thoughtStatusSent = false;
    const toolCalls = [];
    const rawModelParts = [];

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data: ')) continue;
        const jsonStr = trimmed.slice(6);
        let parsed;
        try {
          parsed = JSON.parse(jsonStr);
        } catch (_) {
          continue;
        }
        if (parsed.error) {
          throw new Error(`Error de Google Gemini: ${parsed.error.message || JSON.stringify(parsed.error)}`);
        }
        const candidate = parsed.candidates?.[0];
        const parts = candidate?.content?.parts;
        if (Array.isArray(parts)) {
          for (const p of parts) {
            rawModelParts.push(p);
            if (p && p.thought === true) {
              if (p.text) {
                accumulatedThought += p.text;
                onThought?.(p.text);
              }
              if (!thoughtStatusSent) {
                onStatus?.('Reflexionando...');
                thoughtStatusSent = true;
              }
            } else if (p && p.text) {
              if (!stepSpacingAdded && stepCount > 1 && updatedLastText && !updatedLastText.endsWith('\n')) {
                onChunk?.('\n\n');
                updatedLastText += '\n\n';
              }
              stepSpacingAdded = true;
              accumulatedText += p.text;
              updatedLastText += p.text;
              onChunk?.(p.text);
            }
            if (p && p.functionCall) {
              toolCalls.push(p.functionCall);
            }
          }
        }
      }
    }

    return { accumulatedText, accumulatedThought, lastAccumulatedText: updatedLastText, toolCalls, rawModelParts };
  }

  /**
   * Acumula deltas de tool_calls de OpenRouter evitando colisiones cuando varios llamados
   * comparten index: 0 (o lo omiten) con distinto id.
   */
  createToolCallAccumulator() {
    return {
      entries: new Map(),
      byId: new Map(),
      activeKeyByIndex: new Map(),
      seq: 0
    };
  }

  accumulateOpenRouterToolCalls(acc, deltaToolCalls) {
    if (!acc || !Array.isArray(deltaToolCalls)) return;
    for (const tc of deltaToolCalls) {
      if (!tc) continue;
      const hasIdx = tc.index !== undefined && tc.index !== null;
      const rawIdx = hasIdx ? tc.index : 0;
      const tcId = (typeof tc.id === 'string' && tc.id.trim()) ? tc.id.trim() : '';

      let key = null;
      if (tcId && acc.byId.has(tcId)) {
        key = acc.byId.get(tcId);
        acc.activeKeyByIndex.set(rawIdx, key);
      } else if (tcId) {
        const prevKey = acc.activeKeyByIndex.get(rawIdx);
        const prevEntry = prevKey ? acc.entries.get(prevKey) : null;
        if (prevEntry && !prevEntry.hasRealId) {
          prevEntry.id = tcId;
          prevEntry.hasRealId = true;
          acc.byId.set(tcId, prevKey);
          key = prevKey;
        } else {
          key = `id:${tcId}`;
          acc.entries.set(key, {
            id: tcId,
            hasRealId: true,
            name: '',
            arguments: ''
          });
          acc.byId.set(tcId, key);
          acc.activeKeyByIndex.set(rawIdx, key);
        }
      } else {
        const prevKey = acc.activeKeyByIndex.get(rawIdx);
        const prevEntry = prevKey ? acc.entries.get(prevKey) : null;
        let shouldStartNew = !prevEntry;
        if (prevEntry && tc.function?.name && prevEntry.name && prevEntry.name !== tc.function.name && !tc.function.name.startsWith(prevEntry.name)) {
          const trimmedArgs = prevEntry.arguments.trim();
          if (trimmedArgs.startsWith('{') && trimmedArgs.endsWith('}')) {
            try {
              JSON.parse(trimmedArgs);
              shouldStartNew = true;
            } catch (_) {}
          }
        }
        if (shouldStartNew) {
          const seq = ++acc.seq;
          key = `synth:${rawIdx}:${seq}`;
          acc.entries.set(key, {
            id: `call_${Date.now()}_${seq}_${rawIdx}`,
            hasRealId: false,
            name: '',
            arguments: ''
          });
          acc.activeKeyByIndex.set(rawIdx, key);
        } else {
          key = prevKey;
        }
      }

      const existing = acc.entries.get(key);
      if (!existing) continue;

      if (tc.function?.name) {
        const incomingName = tc.function.name;
        if (!existing.name) {
          existing.name = incomingName;
        } else if (existing.name === incomingName) {
          // Proveedor repite el nombre completo en cada chunk
        } else if (incomingName.startsWith(existing.name)) {
          existing.name = incomingName;
        } else if (!existing.name.endsWith(incomingName)) {
          existing.name += incomingName;
        }
      }

      if (typeof tc.function?.arguments === 'string' && tc.function.arguments.length > 0) {
        existing.arguments += tc.function.arguments;
      }
    }
  }

  async readOpenRouterSseStream(res, { stepCount = 1, lastAccumulatedText = '', onChunk, onStatus, onThought } = {}) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let accumulatedText = '';
    let updatedLastText = lastAccumulatedText;
    let stepSpacingAdded = false;
    let thoughtStatusSent = false;
    const toolAcc = this.createToolCallAccumulator();

    const processLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) return;
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;
      let parsed;
      try {
        parsed = JSON.parse(dataStr);
      } catch (_) {
        return;
      }
      if (parsed.error) {
        throw new Error(`Error OpenRouter: ${parsed.error.message || JSON.stringify(parsed.error)}`);
      }
      const delta = parsed.choices?.[0]?.delta;
      if (!delta) return;

      const reasoningChunk = delta.reasoning || delta.reasoning_content;
      if (reasoningChunk && typeof reasoningChunk === 'string') {
        onThought?.(reasoningChunk);
        if (!thoughtStatusSent) {
          onStatus?.('Reflexionando...');
          thoughtStatusSent = true;
        }
      }

      if (delta.content) {
        if (!stepSpacingAdded) {
          onStatus?.('Escribiendo respuesta...');
          if (stepCount > 1 && updatedLastText && !updatedLastText.endsWith('\n')) {
            onChunk?.('\n\n');
            updatedLastText += '\n\n';
          }
        }
        stepSpacingAdded = true;
        accumulatedText += delta.content;
        updatedLastText += delta.content;
        onChunk?.(delta.content);
      }

      if (delta.tool_calls && Array.isArray(delta.tool_calls)) {
        this.accumulateOpenRouterToolCalls(toolAcc, delta.tool_calls);
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        processLine(line);
      }
    }

    const tail = (buffer + decoder.decode()).trim();
    if (tail) {
      for (const line of tail.split('\n')) {
        processLine(line);
      }
    }

    const toolCallsArray = Array.from(toolAcc.entries.values()).map(tc => ({
      id: tc.id,
      type: 'function',
      function: { name: tc.name, arguments: tc.arguments }
    }));

    return { accumulatedText, lastAccumulatedText: updatedLastText, toolCallsArray };
  }

  /**
   * Implementación de streaming y function calling para Google Gemini Oficial.
   */
  async streamChatGemini({ apiKey, model, messages, appContext, signal, onChunk, onStatus, onThought, onToolExecute, maxToolSteps }) {
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey) throw new Error('No se ha configurado la Clave de API de Google AI Studio.');

    const targetModel = this.normalizeGeminiModel(model);
    const systemPrompt = this.buildSystemPrompt(appContext);
    const endpoint = `${this.geminiBaseUrl}/models/${encodeURIComponent(targetModel)}:streamGenerateContent?key=${encodeURIComponent(cleanKey)}&alt=sse`;

    const contents = this.buildGeminiContents(messages);

    const MAX_TOOL_STEPS = 10;
    const maxSteps = (typeof maxToolSteps === 'number' && maxToolSteps > 0) ? Math.floor(maxToolSteps) : MAX_TOOL_STEPS;
    let stepCount = 0;
    let lastAccumulatedText = '';
    let allThoughts = '';

    while (stepCount < maxSteps) {
      stepCount++;
      if (signal?.aborted) throw new Error('Operación cancelada por el usuario.');

      onStatus?.(stepCount === 1 ? 'Pensando...' : 'Procesando resultado...');

      const useTools = this.hasActionIntent(messages);
      const payload = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 8192
        }
      };

      if (useTools) {
        payload.tools = [{ functionDeclarations: GEMINI_FUNCTION_DECLARATIONS }];
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey
        },
        body: JSON.stringify(payload),
        signal
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Error de Google Gemini (${res.status}): ${this.extractErrorMessage(errText, res.status)}`);
      }

      const stepRes = await this.readGeminiSseStream(res, {
        stepCount,
        lastAccumulatedText,
        onChunk,
        onStatus,
        onThought
      });
      lastAccumulatedText = stepRes.lastAccumulatedText;
      if (stepRes.accumulatedThought) allThoughts += stepRes.accumulatedThought;

      // Si no hubo llamadas a herramientas, la respuesta terminó
      if (stepRes.toolCalls.length === 0) {
        const reply = stepRes.accumulatedText.trim() || lastAccumulatedText.trim() || 'He procesado tu consulta. ¿En qué más puedo apoyarte?';
        return allThoughts.trim()
          ? { role: 'assistant', content: reply, thought: allThoughts.trim() }
          : { role: 'assistant', content: reply };
      }

      // Preservar partes originales del modelo (incluyendo texto y thoughtSignature si aplica)
      contents.push({
        role: 'model',
        parts: stepRes.rawModelParts.length > 0 ? stepRes.rawModelParts : stepRes.toolCalls.map(tc => ({ functionCall: tc }))
      });

      // Ejecutar cada función y agrupar todas las functionResponse en un único turno
      const functionResponseParts = [];
      for (const tc of stepRes.toolCalls) {
        const rawFnName = tc.name;
        const fnName = this.normalizeToolName(rawFnName);
        const fnArgs = (tc.args && typeof tc.args === 'object') ? tc.args : {};

        onStatus?.(`Ejecutando acción: ${this.formatToolActionName(fnName)}...`);

        let resultData = {};
        try {
          if (typeof onToolExecute === 'function') {
            const r = await onToolExecute(fnName, fnArgs);
            resultData = { result: typeof r === 'string' ? r : JSON.stringify(r) };
          } else {
            resultData = { result: `Acción ${fnName} completada.` };
          }
        } catch (e) {
          resultData = { error: e.message };
        }

        functionResponseParts.push({
          functionResponse: {
            name: rawFnName || fnName,
            response: resultData
          }
        });
      }

      if (functionResponseParts.length > 0) {
        contents.push({
          role: 'function',
          parts: functionResponseParts
        });
      }
    }

    // Al alcanzar MAX_TOOL_STEPS, ejecutar llamada final de síntesis SIN herramientas
    if (signal?.aborted) throw new Error('Operación cancelada por el usuario.');
    onStatus?.('Sintetizando resumen final...');
    try {
      const synthesisPayload = {
        systemInstruction: {
          parts: [{
            text: systemPrompt + '\n\n[CIERRE SIN HERRAMIENTAS]: Has alcanzado el límite de pasos de herramientas para este turno. Resume en español de forma clara y fraterna todo lo realizado hasta ahora sin invocar herramientas.'
          }]
        },
        contents,
        generationConfig: {
          temperature: 0.5,
          maxOutputTokens: 4096
        }
      };
      const synthRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey
        },
        body: JSON.stringify(synthesisPayload),
        signal
      });
      if (synthRes.ok) {
        const synthStream = await this.readGeminiSseStream(synthRes, {
          stepCount: maxSteps + 1,
          lastAccumulatedText,
          onChunk,
          onStatus,
          onThought
        });
        lastAccumulatedText = synthStream.lastAccumulatedText;
        if (synthStream.accumulatedThought) allThoughts += synthStream.accumulatedThought;
      }
    } catch (synthErr) {
      if (signal?.aborted || synthErr?.name === 'AbortError') throw synthErr;
      console.warn('[cloudManager] Error en síntesis final Gemini:', synthErr.message);
    }

    const finalContent = lastAccumulatedText.trim() || 'He completado las acciones solicitadas.';
    return allThoughts.trim()
      ? { role: 'assistant', content: finalContent, thought: allThoughts.trim() }
      : { role: 'assistant', content: finalContent };
  }

  /**
   * Implementación de streaming y function calling para OpenRouter / OpenAI.
   */
  async streamChatOpenRouter({ apiKey, model, baseUrl, messages, appContext, signal, onChunk, onStatus, onThought, onToolExecute, maxToolSteps }) {
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey) throw new Error('No se ha configurado la Clave de API de OpenRouter.');

    const isOpenRouterEndpoint = !baseUrl || baseUrl.includes('openrouter.ai');
    const endpoint = (baseUrl || this.openRouterBaseUrl).replace(/\/$/, '') + '/chat/completions';
    const targetModel = this.normalizeOpenRouterModel(model, isOpenRouterEndpoint);
    const systemPrompt = this.buildSystemPrompt(appContext);

    const normalizedMessages = this.buildOpenRouterMessages(messages);
    const recentMessages = normalizedMessages.slice(-8);

    const conversation = [
      { role: 'system', content: systemPrompt },
      ...recentMessages
    ];

    const MAX_TOOL_STEPS = 10;
    const maxSteps = (typeof maxToolSteps === 'number' && maxToolSteps > 0) ? Math.floor(maxToolSteps) : MAX_TOOL_STEPS;
    let stepCount = 0;
    let lastAccumulatedText = '';

    while (stepCount < maxSteps) {
      stepCount++;
      if (signal?.aborted) throw new Error('Operación cancelada por el usuario.');

      onStatus?.(stepCount === 1 ? 'Pensando...' : 'Procesando resultado...');

      const useTools = this.hasActionIntent(recentMessages);
      const payload = this.buildOpenRouterPayload({
        model: targetModel,
        baseUrl,
        messages: conversation,
        useTools,
        stream: true,
        temperature: 0.7,
        maxTokens: 8192
      });

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${cleanKey}`,
          'HTTP-Referer': 'https://github.com/pastoral-organizer',
          'X-Title': 'Organizador Pastoral Desktop'
        },
        body: JSON.stringify(payload),
        signal
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Error OpenRouter (${res.status}): ${this.extractErrorMessage(errText, res.status)}`);
      }

      const stepRes = await this.readOpenRouterSseStream(res, {
        stepCount,
        lastAccumulatedText,
        onChunk,
        onStatus,
        onThought
      });
      lastAccumulatedText = stepRes.lastAccumulatedText;

      if (stepRes.toolCallsArray.length === 0) {
        const reply = stepRes.accumulatedText.trim() || lastAccumulatedText.trim() || 'He procesado tu consulta. ¿En qué más puedo apoyarte?';
        return { role: 'assistant', content: reply };
      }

      conversation.push({
        role: 'assistant',
        content: stepRes.accumulatedText || null,
        tool_calls: stepRes.toolCallsArray
      });

      for (const tc of stepRes.toolCallsArray) {
        const fnName = this.normalizeToolName(tc.function?.name);
        const { args: fnArgs, parseError } = this.parseToolArguments(tc.function?.arguments);

        if (parseError) {
          conversation.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: fnName,
            content: JSON.stringify({
              success: false,
              error: `Argumentos JSON inválidos o truncados (${parseError}). Por favor divide la operación en lotes más pequeños (máx. 20 elementos por llamada) e intenta de nuevo.`
            })
          });
          continue;
        }

        onStatus?.(`Ejecutando: ${this.formatToolActionName(fnName)}...`);

        let resultMessage = '';
        try {
          if (typeof onToolExecute === 'function') {
            const r = await onToolExecute(fnName, fnArgs);
            resultMessage = typeof r === 'string' ? r : JSON.stringify(r);
          } else {
            resultMessage = JSON.stringify({ success: true });
          }
        } catch (execErr) {
          resultMessage = JSON.stringify({ success: false, error: execErr.message });
        }

        conversation.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: fnName,
          content: resultMessage
        });
      }
    }

    // Al alcanzar MAX_TOOL_STEPS, ejecutar llamada final de síntesis SIN herramientas
    if (signal?.aborted) throw new Error('Operación cancelada por el usuario.');
    onStatus?.('Sintetizando resumen final...');
    try {
      const synthMessages = [
        {
          role: 'system',
          content: systemPrompt + '\n\n[CIERRE SIN HERRAMIENTAS]: Has alcanzado el límite de pasos de herramientas para este turno. Resume en español de forma clara y fraterna lo realizado hasta ahora sin invocar herramientas.'
        },
        ...conversation.slice(1)
      ];
      const synthPayload = this.buildOpenRouterPayload({
        model: targetModel,
        baseUrl,
        messages: synthMessages,
        useTools: false,
        stream: true,
        temperature: 0.5,
        maxTokens: 4096
      });
      const synthRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${cleanKey}`,
          'HTTP-Referer': 'https://github.com/pastoral-organizer',
          'X-Title': 'Organizador Pastoral Desktop'
        },
        body: JSON.stringify(synthPayload),
        signal
      });
      if (synthRes.ok) {
        const synthStream = await this.readOpenRouterSseStream(synthRes, {
          stepCount: maxSteps + 1,
          lastAccumulatedText,
          onChunk,
          onStatus,
          onThought
        });
        lastAccumulatedText = synthStream.lastAccumulatedText;
      }
    } catch (synthErr) {
      if (signal?.aborted || synthErr?.name === 'AbortError') throw synthErr;
      console.warn('[cloudManager] Error en síntesis final OpenRouter:', synthErr.message);
    }

    return {
      role: 'assistant',
      content: lastAccumulatedText.trim() || '¡Listo! He registrado todas las actividades correspondientes en tu agenda y calendario pastoral.'
    };
  }

  // Utilidades de apoyo
  extractTextFromDataUrl(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') return '';
    const match = dataUrl.match(/^data:([^;]+);base64,([\s\S]+)$/);
    if (!match) return '';
    const mime = match[1].toLowerCase().trim();
    try {
      const buf = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
      if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/csv') {
        return buf.toString('utf8');
      }
      if (mime === 'application/pdf') {
        const zlib = require('zlib');
        const str = buf.toString('binary');
        let extracted = '';
        const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
        let m;
        while ((m = streamRegex.exec(str)) !== null) {
          const raw = Buffer.from(m[1], 'binary');
          let decompressed = '';
          try {
            decompressed = zlib.inflateSync(raw).toString('utf8');
          } catch (_) {
            try { decompressed = zlib.inflateRawSync(raw).toString('utf8'); } catch (__) { decompressed = raw.toString('utf8'); }
          }
          const tjRegex = /\(([^)]+)\)\s*Tj/g;
          let tj;
          while ((tj = tjRegex.exec(decompressed)) !== null) {
            extracted += tj[1] + ' ';
          }
          const tjArrRegex = /\[([\s\S]*?)\]\s*TJ/g;
          while ((tj = tjArrRegex.exec(decompressed)) !== null) {
            const parts = tj[1].match(/\(([^)]+)\)/g);
            if (parts) extracted += parts.map(p => p.slice(1, -1)).join('') + ' ';
          }
        }
        return extracted.trim();
      }
    } catch (err) {
      console.warn('[CloudManager] Error al extraer texto en Node:', err);
    }
    return '';
  }

  parseDataUrl(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') return { mimeType: 'application/octet-stream', base64Data: '' };
    const match = dataUrl.match(/^data:([^;]+);base64,([\s\S]+)$/);
    if (match) {
      return { mimeType: match[1].trim(), base64Data: match[2].replace(/\s/g, '') };
    }
    return { mimeType: 'application/octet-stream', base64Data: dataUrl.replace(/\s/g, '') };
  }

  parseNoteJson(rawContent) {
    let cleaned = rawContent.trim();
    if (cleaned.startsWith('```json')) {
      cleaned = cleaned.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
    } else if (cleaned.startsWith('```')) {
      cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }

    try {
      const parsed = JSON.parse(cleaned);
      return {
        title: parsed.title || 'Nota desde imagen',
        body: parsed.body || rawContent,
        tags: Array.isArray(parsed.tags) ? parsed.tags : ['Desde imagen']
      };
    } catch (_) {
      return {
        title: 'Nota desde imagen',
        body: rawContent,
        tags: ['Desde imagen']
      };
    }
  }

  extractErrorMessage(errText, status) {
    if (!errText) return status ? `Error HTTP ${status}` : 'Error desconocido';
    try {
      const parsed = JSON.parse(errText);
      if (parsed.error) {
        const details = parsed.error.details;
        const reason = Array.isArray(details) && details[0]?.reason;
        const msg = parsed.error.message || '';
        if (reason === 'ACCESS_TOKEN_TYPE_UNSUPPORTED' || parsed.error.status === 'UNAUTHENTICATED' || msg.toLowerCase().includes('api key not valid')) {
          return 'Clave no autorizada para la API de Gemini (401: ACCESS_TOKEN_TYPE_UNSUPPORTED). Tu proyecto de Google Cloud debe tener habilitada la "Generative Language API". Actívala en console.cloud.google.com/apis/library/generativelanguage.googleapis.com o genera una clave en un proyecto limpio en Google AI Studio.';
        }
        if (parsed.error.message) return parsed.error.message;
      }
      if (parsed.message) return parsed.message;
    } catch (_) {}

    if (status === 429 || (typeof errText === 'string' && (errText.includes('429') || errText.toLowerCase().includes('rate limit')))) {
      return 'Límite de solicitudes temporal (429 Rate Limit). El servidor gratuito de este modelo está congestionado en este instante. Espera unos segundos o el sistema usará un modelo de respaldo.';
    }

    if (typeof errText === 'string') {
      if (errText.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errText.toLowerCase().includes('api key not valid')) {
        return 'Clave no autorizada para la API de Gemini (401: ACCESS_TOKEN_TYPE_UNSUPPORTED). Tu proyecto de Google Cloud debe tener habilitada la "Generative Language API". Actívala en console.cloud.google.com/apis/library/generativelanguage.googleapis.com o genera una clave en un proyecto limpio en Google AI Studio.';
      }
      return errText.slice(0, 160);
    }
    return status ? `Error HTTP ${status}` : 'Error desconocido';
  }

  formatToolActionName(name) {
    const map = {
      create_note: 'Crear nota pastoral',
      edit_note: 'Modificar nota pastoral',
      delete_note: 'Eliminar nota pastoral',
      batch_create_events: 'Registrar lote de eventos en calendario',
      preview_batch_events: 'Preparar vista previa de cronograma',
      search_records: 'Buscar registros en la base pastoral',
      create_event: 'Registrar evento en calendario',
      edit_event: 'Modificar evento del calendario',
      reschedule_event: 'Reprogramar evento del calendario',
      delete_event: 'Eliminar evento del calendario',
      cancel_event: 'Cancelar evento del calendario',
      toggle_event_checklist_item: 'Actualizar checklist de evento',
      generate_event_announcement: 'Redactar circular o convocatoria',
      create_task: 'Crear tarea',
      edit_task: 'Actualizar tarea',
      delete_task: 'Eliminar tarea',
      create_group: 'Registrar grupo comunitario',
      edit_group: 'Modificar grupo comunitario',
      delete_group: 'Eliminar grupo comunitario',
      create_person: 'Añadir persona al directorio',
      edit_person: 'Actualizar ficha de persona',
      delete_person: 'Eliminar persona del directorio',
      create_song: 'Añadir canto al cancionero',
      edit_song: 'Editar canto del cancionero',
      delete_song: 'Eliminar canto del cancionero',
      create_liturgical_script: 'Crear guión litúrgico',
      edit_liturgical_script: 'Actualizar guión litúrgico',
      delete_liturgical_script: 'Eliminar guión litúrgico',
      get_daily_gospel_and_saint: 'Consultar Evangelio y Santo del día',
      create_attendance_session: 'Registrar sesión de asistencia',
      delete_attendance_session: 'Eliminar sesión de asistencia',
      create_finance_entry: 'Registrar movimiento de finanzas/colecta',
      delete_finance_entry: 'Eliminar movimiento financiero',
      update_app_settings: 'Actualizar preferencias de la aplicación'
    };
    return map[name] || name;
  }
}

module.exports = new CloudManager();
