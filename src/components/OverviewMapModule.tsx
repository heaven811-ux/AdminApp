import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Activity,
  AlertTriangle,
  Car,
  Crosshair,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldBan,
  Users,
} from 'lucide-react';
import {
  getTrustTier,
  type ModuleId,
  type MoxiTrip,
  type MoxiUser,
} from '../types/moxi';

interface OverviewMapModuleProps {
  users: MoxiUser[];
  trips: MoxiTrip[];
  openTicketsCount: number;
  loading: boolean;
  lastUpdated: Date | null;
  onRefresh: () => void;
  onNavigateModule: (module: ModuleId) => void;
}

type MapLayerFilter = 'all' | 'trips' | 'drivers';

const ACTIVE_TRIP_STATES = new Set([
  'en_curso',
  'aceptado',
  'recogiendo',
  'en_camino',
  'en_ruta',
  'in_progress',
  'active',
  'accepted',
  'picked_up',
  'ongoing',
  'started',
]);

// Default center (Bogotá, CO) when no GPS coordinates exist yet
const DEFAULT_CENTER: [number, number] = [4.711, -74.0721];

export const OverviewMapModule: React.FC<OverviewMapModuleProps> = ({
  users,
  trips,
  openTicketsCount,
  loading,
  lastUpdated,
  onRefresh,
  onNavigateModule,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const [layerFilter, setLayerFilter] = useState<MapLayerFilter>('all');
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);

  const activeTrips = useMemo(
    () => trips.filter((t) => ACTIVE_TRIP_STATES.has(t.estado)),
    [trips]
  );

  const totalDriversCount = useMemo(
    () =>
      users.filter((u) => u.rol === 'conductor' || u.has_vehiculo_doc).length,
    [users]
  );

  const docsLinkedCount = useMemo(
    () => users.filter((u) => u.has_vehiculo_doc).length,
    [users]
  );

  const onlineDrivers = useMemo(
    () =>
      users.filter(
        (u) => u.rol === 'conductor' && u.disponible && !u.bloqueado
      ),
    [users]
  );

  const blockedUsersCount = useMemo(
    () =>
      users.filter((u) => u.bloqueado || u.calificacion <= 1.4).length,
    [users]
  );

  const pendingAlertsCount = useMemo(() => {
    const pendingDrivers = users.filter(
      (u) =>
        u.rol === 'conductor' &&
        (u.estado_verificacion === 'pendiente' ||
          u.estado_verificacion === 'en_revision')
    ).length;
    const cautionUsers = users.filter(
      (u) => !u.bloqueado && getTrustTier(u.calificacion, u.bloqueado).tier === 'precaucion'
    ).length;
    return pendingDrivers + cautionUsers + openTicketsCount;
  }, [users, openTicketsCount]);

  const driversWithCoords = useMemo(
    () =>
      onlineDrivers.filter(
        (d) => d.latitud !== null && d.longitud !== null
      ),
    [onlineDrivers]
  );

  const tripsWithCoords = useMemo(
    () =>
      activeTrips.filter(
        (t) => t.origen_lat !== null && t.origen_lng !== null
      ),
    [activeTrips]
  );

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: DEFAULT_CENTER,
      zoom: 12,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const layerGroup = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;
    layerGroupRef.current = layerGroup;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Render active trips and available drivers onto Leaflet layerGroup
  useEffect(() => {
    const map = mapInstanceRef.current;
    const layerGroup = layerGroupRef.current;
    if (!map || !layerGroup) return;

    layerGroup.clearLayers();
    const boundsPoints: [number, number][] = [];

    if (layerFilter === 'all' || layerFilter === 'trips') {
      tripsWithCoords.forEach((trip) => {
        if (trip.origen_lat === null || trip.origen_lng === null) return;
        const origin: [number, number] = [trip.origen_lat, trip.origen_lng];
        boundsPoints.push(origin);

        const isSelected = selectedTripId === trip.id;

        const originMarker = L.circleMarker(origin, {
          radius: isSelected ? 10 : 7,
          color: '#0B1120',
          weight: 2,
          fillColor: '#FACC15',
          fillOpacity: 1,
        });

        originMarker.bindPopup(
          `<div class="text-xs space-y-1 min-w-[180px]">
            <p class="font-semibold text-[#FACC15]">Viaje en curso</p>
            <p class="text-white font-medium">${trip.conductor_nombre}</p>
            <p class="text-slate-300">Pasajero: ${trip.pasajero_nombre}</p>
            <p class="text-slate-400">Placa: ${trip.vehiculo_placa}</p>
            <p class="text-slate-300 pt-1 border-t border-white/10">${trip.origen_texto} → ${trip.destino_texto}</p>
          </div>`,
          { className: 'moxi-leaflet-popup' }
        );

        originMarker.on('click', () => {
          setSelectedTripId(trip.id);
          setSelectedDriverId(null);
        });

        originMarker.addTo(layerGroup);

        if (trip.destino_lat !== null && trip.destino_lng !== null) {
          const dest: [number, number] = [trip.destino_lat, trip.destino_lng];
          boundsPoints.push(dest);

          L.polyline([origin, dest], {
            color: '#FACC15',
            weight: isSelected ? 3.5 : 2,
            opacity: isSelected ? 0.95 : 0.65,
            dashArray: '6 6',
          }).addTo(layerGroup);

          L.circleMarker(dest, {
            radius: 5,
            color: '#FACC15',
            weight: 2,
            fillColor: '#0B1120',
            fillOpacity: 1,
          })
            .bindTooltip(`Destino: ${trip.destino_texto}`, {
              direction: 'top',
            })
            .addTo(layerGroup);
        }
      });
    }

    if (layerFilter === 'all' || layerFilter === 'drivers') {
      driversWithCoords.forEach((driver) => {
        if (driver.latitud === null || driver.longitud === null) return;
        const pos: [number, number] = [driver.latitud, driver.longitud];
        boundsPoints.push(pos);

        const isSelected = selectedDriverId === driver.id;

        const driverMarker = L.circleMarker(pos, {
          radius: isSelected ? 10 : 7,
          color: '#0B1120',
          weight: 2,
          fillColor: '#22C55E',
          fillOpacity: 0.95,
        });

        driverMarker.bindPopup(
          `<div class="text-xs space-y-1 min-w-[170px]">
            <p class="font-semibold text-emerald-400">Vehículo disponible</p>
            <p class="text-white font-medium">${driver.nombre}</p>
            <p class="text-slate-300">${driver.vehiculo_marca} ${driver.vehiculo_modelo}</p>
            <p class="text-slate-400 font-mono">Placa: ${driver.vehiculo_placa}</p>
            <p class="text-[#FACC15] font-mono">Calificación: ${driver.calificacion.toFixed(1)} ★</p>
          </div>`,
          { className: 'moxi-leaflet-popup' }
        );

        driverMarker.on('click', () => {
          setSelectedDriverId(driver.id);
          setSelectedTripId(null);
        });

        driverMarker.addTo(layerGroup);
      });
    }

    if (boundsPoints.length > 0 && !selectedTripId && !selectedDriverId) {
      const bounds = L.latLngBounds(boundsPoints);
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: 14 });
    }
  }, [
    layerFilter,
    tripsWithCoords,
    driversWithCoords,
    selectedTripId,
    selectedDriverId,
  ]);

  const handleCenterFleet = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    setSelectedTripId(null);
    setSelectedDriverId(null);

    const points: [number, number][] = [];
    tripsWithCoords.forEach((t) => {
      if (t.origen_lat !== null && t.origen_lng !== null) {
        points.push([t.origen_lat, t.origen_lng]);
      }
    });
    driversWithCoords.forEach((d) => {
      if (d.latitud !== null && d.longitud !== null) {
        points.push([d.latitud, d.longitud]);
      }
    });

    if (points.length > 0) {
      map.fitBounds(L.latLngBounds(points), { padding: [48, 48], maxZoom: 14 });
    } else {
      map.setView(DEFAULT_CENTER, 12);
    }
  };

  const focusMapLocation = (lat: number | null, lng: number | null) => {
    if (lat === null || lng === null || !mapInstanceRef.current) return;
    mapInstanceRef.current.flyTo([lat, lng], 15, { duration: 0.7 });
  };

  const selectedTrip = activeTrips.find((t) => t.id === selectedTripId) || null;
  const selectedDriver =
    onlineDrivers.find((d) => d.id === selectedDriverId) || null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-white">
            Panel General y Mapa en Vivo
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Supervisión operativa de{' '}
            <span className="font-mono text-white tabular-nums">
              {users.length}
            </span>{' '}
            usuarios registrados en{' '}
            <span className="font-mono text-[#CBD5E1]">usuarios</span> ·{' '}
            <span className="font-mono text-white tabular-nums">
              {docsLinkedCount}
            </span>{' '}
            expedientes en{' '}
            <span className="font-mono text-[#CBD5E1]">
              vehiculos_documentos
            </span>
            .
          </p>
        </div>

        <div className="flex items-center gap-4">
          {lastUpdated && (
            <span className="text-xs text-[#94A3B8] font-mono tabular-nums">
              Actualizado:{' '}
              {lastUpdated.toLocaleTimeString('es-CO', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })}
            </span>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[#151E32] px-4 py-2 text-xs font-semibold text-white transition hover:border-[#FACC15]/50 hover:text-[#FACC15] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar datos
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-white/10 bg-[#151E32] p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#94A3B8]">
              Viajes activos
            </span>
            <Activity className="h-4 w-4 text-[#FACC15]" />
          </div>
          <p className="mt-3 font-mono text-3xl font-bold text-white tabular-nums">
            {activeTrips.length}
          </p>
          <p className="mt-1.5 text-xs text-[#94A3B8]">
            {trips.length} viajes registrados recientes
          </p>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#151E32] p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#94A3B8]">
              Conductores conectados
            </span>
            <Car className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-3 font-mono text-3xl font-bold text-white tabular-nums">
            {onlineDrivers.length}
          </p>
          <p className="mt-1.5 text-xs text-[#94A3B8]">
            {driversWithCoords.length} con GPS · {totalDriversCount} registrados
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateModule('approvals')}
          className="rounded-xl border border-white/10 bg-[#151E32] p-5 text-left transition hover:border-[#FACC15]/40 cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#94A3B8]">
              Alertas pendientes
            </span>
            <AlertTriangle className="h-4 w-4 text-orange-400" />
          </div>
          <p className="mt-3 font-mono text-3xl font-bold text-white tabular-nums">
            {pendingAlertsCount}
          </p>
          <p className="mt-1.5 text-xs text-[#94A3B8]">
            Docs, precaución y {openTicketsCount} tickets abiertos
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigateModule('moderation')}
          className="rounded-xl border border-white/10 bg-[#151E32] p-5 text-left transition hover:border-red-500/40 cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#94A3B8]">
              Usuarios bloqueados
            </span>
            <ShieldBan className="h-4 w-4 text-red-400" />
          </div>
          <p className="mt-3 font-mono text-3xl font-bold text-white tabular-nums">
            {blockedUsersCount}
          </p>
          <p className="mt-1.5 text-xs text-[#94A3B8]">
            Requieren revisión o desbloqueo manual
          </p>
        </button>
      </div>

      {/* Wide Map + Active Fleet Dispatch Column */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_360px]">
        {/* Map Container */}
        <div className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#151E32]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-3.5">
            <div className="flex items-center gap-5 text-xs">
              <span className="font-semibold text-white">Mapa Operativo</span>
              <span className="flex items-center gap-1.5 text-[#CBD5E1]">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#FACC15]" />
                Viajes en curso ({tripsWithCoords.length})
              </span>
              <span className="flex items-center gap-1.5 text-[#CBD5E1]">
                <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />
                Vehículos disponibles ({driversWithCoords.length})
              </span>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center rounded-lg bg-[#0B1120] p-1 border border-white/10">
                <button
                  type="button"
                  onClick={() => setLayerFilter('all')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                    layerFilter === 'all'
                      ? 'bg-[#FACC15] text-[#0B1120]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Todos
                </button>
                <button
                  type="button"
                  onClick={() => setLayerFilter('trips')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                    layerFilter === 'trips'
                      ? 'bg-[#FACC15] text-[#0B1120]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Viajes
                </button>
                <button
                  type="button"
                  onClick={() => setLayerFilter('drivers')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                    layerFilter === 'drivers'
                      ? 'bg-[#FACC15] text-[#0B1120]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Vehículos
                </button>
              </div>

              <button
                type="button"
                onClick={handleCenterFleet}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0B1120] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition hover:border-[#FACC15]/50 hover:text-white cursor-pointer whitespace-nowrap"
              >
                <Crosshair className="h-3.5 w-3.5 text-[#FACC15]" />
                Centrar flota
              </button>
            </div>
          </div>

          <div className="relative h-[520px] w-full bg-[#0B1120]">
            <div ref={mapContainerRef} className="h-full w-full z-0" />
          </div>
        </div>

        {/* Live Dispatch Sidebar Panel */}
        <div className="flex h-[578px] flex-col rounded-xl border border-white/10 bg-[#151E32]">
          <div className="border-b border-white/10 px-5 py-3.5">
            <h3 className="text-sm font-semibold text-white">
              Unidades y Viajes Activos
            </h3>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Selecciona un registro para ubicarlo en el mapa.
            </p>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06]">
            {activeTrips.length === 0 && onlineDrivers.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                <Users className="h-8 w-8 text-[#475569]" />
                <p className="mt-3 text-sm font-medium text-white">
                  Sin actividad registrada en curso
                </p>
                <p className="mt-1 text-xs text-[#94A3B8]">
                  Cuando existan viajes activos o conductores conectados con GPS,
                  aparecerán aquí en tiempo real.
                </p>
              </div>
            ) : (
              <>
                {activeTrips.map((trip) => {
                  const isSelected = selectedTripId === trip.id;
                  return (
                    <button
                      key={`trip-${trip.id}`}
                      type="button"
                      onClick={() => {
                        setSelectedTripId(trip.id);
                        setSelectedDriverId(null);
                        focusMapLocation(trip.origen_lat, trip.origen_lng);
                      }}
                      className={`w-full px-5 py-3.5 text-left transition cursor-pointer ${
                        isSelected ? 'bg-[#FACC15]/10' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FACC15]">
                          <Navigation className="h-3.5 w-3.5" />
                          Viaje en curso
                        </span>
                        <span className="font-mono text-xs text-[#94A3B8]">
                          {trip.vehiculo_placa}
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-medium text-white truncate">
                        {trip.conductor_nombre} · {trip.pasajero_nombre}
                      </p>
                      <p className="mt-1 text-xs text-[#94A3B8] truncate">
                        {trip.origen_texto} → {trip.destino_texto}
                      </p>
                    </button>
                  );
                })}

                {onlineDrivers.map((driver) => {
                  const isSelected = selectedDriverId === driver.id;
                  return (
                    <button
                      key={`driver-${driver.id}`}
                      type="button"
                      onClick={() => {
                        setSelectedDriverId(driver.id);
                        setSelectedTripId(null);
                        focusMapLocation(driver.latitud, driver.longitud);
                      }}
                      className={`w-full px-5 py-3.5 text-left transition cursor-pointer ${
                        isSelected ? 'bg-emerald-500/10' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
                          <MapPin className="h-3.5 w-3.5" />
                          Vehículo disponible
                        </span>
                        <span className="font-mono text-xs text-[#CBD5E1] tabular-nums">
                          {driver.calificacion.toFixed(1)} ★
                        </span>
                      </div>
                      <p className="mt-1 text-sm font-medium text-white truncate">
                        {driver.nombre}
                      </p>
                      <p className="mt-1 text-xs text-[#94A3B8] truncate">
                        {driver.vehiculo_marca} {driver.vehiculo_modelo} · Placa{' '}
                        <span className="font-mono text-[#CBD5E1]">
                          {driver.vehiculo_placa}
                        </span>
                      </p>
                    </button>
                  );
                })}
              </>
            )}
          </div>

          {(selectedTrip || selectedDriver) && (
            <div className="border-t border-white/10 bg-[#0B1120]/70 p-4 text-xs">
              {selectedTrip && (
                <div className="space-y-1">
                  <p className="font-semibold text-[#FACC15]">
                    Detalle del viaje seleccionado
                  </p>
                  <p className="text-white">
                    Conductor: {selectedTrip.conductor_nombre} · Pasajero:{' '}
                    {selectedTrip.pasajero_nombre}
                  </p>
                  <p className="text-[#94A3B8]">
                    Estado: {selectedTrip.estado} · Placa:{' '}
                    <span className="font-mono text-white">
                      {selectedTrip.vehiculo_placa}
                    </span>
                  </p>
                </div>
              )}
              {selectedDriver && (
                <div className="space-y-1">
                  <p className="font-semibold text-emerald-400">
                    Conductor disponible seleccionado
                  </p>
                  <p className="text-white">{selectedDriver.nombre}</p>
                  <p className="text-[#94A3B8]">
                    Tel: {selectedDriver.telefono} · Placa:{' '}
                    <span className="font-mono text-white">
                      {selectedDriver.vehiculo_placa}
                    </span>
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
