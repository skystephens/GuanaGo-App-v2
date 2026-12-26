import { makeRequest, registrarLogTrazabilidad } from '../utils/helpers.js';
import { config } from '../config.js';

// Datos mock para cuando Make no está configurado
const MOCK_SERVICES = [
  { id: '1', title: 'Tour Isla de San Andrés', category: 'tour', price: 150, rating: 4.8, image: 'https://images.unsplash.com/photo-1559827260-dc66d52bef19?w=400', publicado: true },
  { id: '2', title: 'Hotel Decameron', category: 'hotel', price: 200, rating: 4.5, image: 'https://images.unsplash.com/photo-1566073771259-6a8506099945?w=400', publicado: true },
  { id: '3', title: 'Snorkel en el Acuario', category: 'tour', price: 80, rating: 4.9, image: 'https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=400', publicado: false },
];

// Mock data para eventos musicales RIMM Caribbean Night
const MOCK_MUSIC_EVENTS = [
  {
    id: 'cn-001',
    eventName: 'Caribbean Night - Live Stieg Edition',
    title: 'Caribbean Night - Live Stieg Edition',
    date: '2026-01-15',
    price: 85000,
    artistName: 'Stieg',
    imageUrl: 'https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=600',
    image: 'https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=600',
    spotifyLink: 'https://open.spotify.com/artist/example',
    description: 'Una noche mágica de música Kriol en vivo con el talento local de San Andrés.',
    category: 'music_event'
  },
  {
    id: 'cn-002',
    eventName: 'Reggae Roots Night',
    title: 'Reggae Roots Night',
    date: '2026-01-22',
    price: 75000,
    artistName: 'Island Vibes Band',
    imageUrl: 'https://images.unsplash.com/photo-1514320291840-2e0a9bf2a9ae?w=600',
    image: 'https://images.unsplash.com/photo-1514320291840-2e0a9bf2a9ae?w=600',
    spotifyLink: 'https://open.spotify.com/artist/example2',
    description: 'Reggae auténtico con sabor caribeño para una noche inolvidable.',
    category: 'music_event'
  },
  {
    id: 'cn-003',
    eventName: 'Calypso Sunset Session',
    title: 'Calypso Sunset Session',
    date: '2026-01-29',
    price: 65000,
    artistName: 'Caribbean Soul',
    imageUrl: 'https://images.unsplash.com/photo-1501612780327-45045538702b?w=600',
    image: 'https://images.unsplash.com/photo-1501612780327-45045538702b?w=600',
    description: 'Calypso y ritmos tradicionales al atardecer frente al mar.',
    category: 'music_event'
  }
];

const fetchServicesFromAirtable = async (includeUnpublishedFlag) => {
  const { apiKey, baseId } = config.airtable;
  if (!apiKey || !baseId) {
    throw new Error('Airtable no configurado para el catálogo de servicios');
  }

  const records = [];
  let offset;
  do {
    const url = new URL(`https://api.airtable.com/v0/${baseId}/${encodeURIComponent('ServiciosTuristicos_SAI')}`);
    url.searchParams.set('pageSize', '100');
    if (offset) url.searchParams.set('offset', offset);

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 200);
      throw new Error(`Airtable respondió con status ${response.status}${detail ? `: ${detail}` : ''}`);
    }

    const data = await response.json();
    records.push(...(data.records || []));
    offset = data.offset;
  } while (offset);

  return records
    .filter((record) => includeUnpublishedFlag || record.fields?.Publicado === true)
    .map((record) => {
      const fields = record.fields || {};
      const title = fields.Servicio || fields['Nombre alternativo'] || fields.Nombre || '';
      const serviceType = fields['Tipo de Servicio'] || 'Tour';
      const normalizedType = serviceType.toLowerCase();
      const category = normalizedType.includes('hotel') || normalizedType.includes('alojamiento')
        ? 'hotel'
        : normalizedType.includes('taxi') || normalizedType.includes('traslado')
          ? 'taxi'
          : normalizedType.includes('paquete')
            ? 'package'
            : 'tour';
      const rawImage = fields.ImagenWP || fields.Imagen || fields.Foto || '';
      const image = typeof rawImage === 'string'
        ? rawImage.split(',').map((url) => url.trim()).find((url) => url.startsWith('http')) || ''
        : Array.isArray(rawImage)
          ? rawImage[0]?.url || ''
          : '';
      const price = Number(String(
        fields.Precio_B2C ||
        fields['Precio B2C'] ||
        fields['Precio actualizado'] ||
        fields.Precio_GuanaGO ||
        fields.Precio ||
        0
      ).replace(/[^0-9.]/g, '')) || 0;
      const description = fields.Descripcion || fields.Itinerario || '';

      return {
        id: record.id,
        title,
        name: title,
        nombre: title,
        category,
        categoria: category,
        type: serviceType,
        tipo: serviceType,
        description,
        descripcion: description,
        price,
        precio: price,
        image,
        publicado: fields.Publicado === true,
        featured: fields.Destacado === true,
        destacado: fields.Destacado === true,
        duration: fields.Duracion || fields.Duración || '',
        capacity: Number(fields.Capacidad) || null,
        location: fields.Ubicacion || 'San Andrés',
      };
    })
    .filter((service) => service.title);
};

/**
 * Obtener todos los servicios turísticos
 */
export const getServices = async (req, res, next) => {
  let includeUnpublishedFlag = false;
  try {
    const { category, featured, search, includeUnpublished } = req.query;
    includeUnpublishedFlag = (includeUnpublished === 'true') || config.featureFlags.includeUnpublished;
    
    // Eventos musicales RIMM Caribbean Night - siempre usar datos locales
    // (No están en Airtable, son gestionados internamente por RIMM)
    if (category === 'music_event') {
      console.log('🎵 Cargando eventos RIMM Caribbean Night (datos locales)');
      return res.json({
        success: true,
        data: MOCK_MUSIC_EVENTS,
        total: MOCK_MUSIC_EVENTS.length,
        source: 'rimm-internal'
      });
    }

    const services = await fetchServicesFromAirtable(includeUnpublishedFlag);
    let filteredServices = services;
    if (category && category !== 'all') {
      filteredServices = filteredServices.filter((service) =>
        service.category === category.toLowerCase() ||
        service.type.toLowerCase().includes(category.toLowerCase())
      );
    }
    if (featured !== undefined) {
      filteredServices = filteredServices.filter((service) => service.featured === (featured === 'true'));
    }
    if (search) {
      const searchTerm = search.toLowerCase();
      filteredServices = filteredServices.filter((service) =>
        service.title.toLowerCase().includes(searchTerm) ||
        service.description.toLowerCase().includes(searchTerm) ||
        service.type.toLowerCase().includes(searchTerm)
      );
    }

    return res.json({
      success: true,
      data: filteredServices,
      total: filteredServices.length,
      source: 'airtable',
    });
  } catch (error) {
    // Make is intentionally not used for reads; on Airtable failure, keep a safe published-only fallback.
    console.warn('⚠️ Error leyendo servicios desde Airtable, usando fallback local:', error.message);
    const filteredMock = includeUnpublishedFlag ? MOCK_SERVICES : MOCK_SERVICES.filter(s => s.publicado !== false);
    res.json({
      success: true,
      data: filteredMock,
      total: filteredMock.length,
      source: 'mock-fallback'
    });
  }
};

/**
 * Obtener un servicio específico por ID
 */
export const getServiceById = async (req, res, next) => {
  try {
    const { id } = req.params;
    
    const result = await makeRequest(
      config.makeWebhooks.services,
      {
        action: 'get',
        serviceId: id
      },
      'GET_SERVICE_BY_ID'
    );

    if (!result.service) {
      return res.status(404).json({
        success: false,
        error: 'Servicio no encontrado'
      });
    }

    res.json({
      success: true,
      data: result.service
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Verificar disponibilidad de un servicio
 */
export const checkAvailability = async (req, res, next) => {
  try {
    const { serviceId, date, people } = req.body;
    
    if (!serviceId || !date || !people) {
      return res.status(400).json({
        success: false,
        error: 'Faltan parámetros requeridos: serviceId, date, people'
      });
    }

    const result = await makeRequest(
      config.makeWebhooks.services,
      {
        action: 'checkAvailability',
        serviceId,
        date,
        people
      },
      'CHECK_AVAILABILITY'
    );

    res.json({
      success: true,
      available: result.available,
      cuposDisponibles: result.cuposDisponibles,
      message: result.message
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Crear o actualizar un servicio (solo para partners/admins)
 */
export const createOrUpdateService = async (req, res, next) => {
  try {
    const serviceData = req.body;
    const { id } = req.params;
    
    const result = await makeRequest(
      config.makeWebhooks.services,
      {
        action: id ? 'update' : 'create',
        serviceId: id,
        service: serviceData,
        userId: req.user.id,
        userRole: req.user.role
      },
      id ? 'UPDATE_SERVICE' : 'CREATE_SERVICE'
    );

    // Registrar log de trazabilidad para creación/actualización de servicio
    await registrarLogTrazabilidad({
      tipo: id ? 'servicio_actualizado' : 'servicio_creado',
      usuarioId: req.user?.id || 'anonimo',
      descripcion: `${id ? 'Actualización' : 'Creación'} de servicio: ${serviceData.title || serviceData.Nombre || 'sin nombre'}`,
      extra: {
        service: result.service,
        userRole: req.user.role
      }
    });

    res.json({
      success: true,
      data: result.service,
      message: id ? 'Servicio actualizado' : 'Servicio creado'
    });
  } catch (error) {
    next(error);
  }
};
