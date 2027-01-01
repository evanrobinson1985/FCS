// portal.html: the page's main code: map, caves, tabs, statistics, accounts.
// Moved out of the page so the security policy can refuse scripts
// written inside pages (script-src without 'unsafe-inline').
// Loaded without ?v= on purpose: browsers check it for changes on each
// visit, so an edit never needs a version bump.
// ===== Consolidated JavaScript =====
// Define entry status options for use in the scripts below
    const entryStatusOptions = [
      { code: "C", label: "Commercial" },
      { code: "D", label: "Destroyed or closed" },
      { code: "F", label: "Forbidden by owner" },
      { code: "G", label: "Government owned" },
      { code: "K", label: "Government park" },
      { code: "L", label: "Locked or gated" },
      { code: "N", label: "Non-government preserve" },
      { code: "P", label: "Private property" },
      { code: "R", label: "Permission required" },
      { code: "W", label: "Waiver required" }
    ];

    // Cave data store - will hold all cave data for the map
    let caveDataStore = [];
    // Active submission ID for single submission view
    let activeSubmissionId = null;
    // Map reference and layers
    let map = null;
    let cavesLayer = null;
    // Base map layers
    let satelliteLayer = null;
    let topoLayer = null;
    let hillshadeLayer = null;
    let osmLayer = null;

    // Global variables for hillshade layers
    let multiAngleHillshadeLayer = null;
    let contourLayer = null;
    let currentContourInterval = 0;

    // Heatmap layer variable
    let heatmapLayer = null;
    // The waypoints heatmap's color stops. Two named styles are offered via
    // the "Color Style" dropdown next to the heatmap toggle; both
    // initializeHeatmap() (initial creation) and resetHeatmapGradient()
    // (re-applied every time the heatmap is toggled on) read the gradient
    // through getHeatmapGradient() below so they never drift apart again.
    const HEATMAP_GRADIENTS = {
      classic: {
        0.0: 'blue',
        0.25: 'cyan',
        0.5: 'lime',
        0.75: 'yellow',
        1.0: 'red'
      },
      vivid: {
        0.1: '#0000FF', // Blue (low)
        0.4: '#FF00FF', // Violet
        0.7: '#00FFFF', // Cyan
        0.8: '#FF8000', // Orange
        1.0: '#FF0000'  // Red (high)
      }
    };
    let heatmapGradientStyle = 'classic';
    function getHeatmapGradient() {
      return HEATMAP_GRADIENTS[heatmapGradientStyle] || HEATMAP_GRADIENTS.classic;
    }

    // Move Waypoints layer variable
    let moveTargetCaveId = null;

    // Global variables for cave maps
    let availableCaveMaps = [];

    let isEditingExistingNarrative = false;

    // Create multiple contour layers with different styles for different intervals
    function initializeTerrainControls() {
      console.log("Initializing terrain controls...");
      
      // Get controls
      const multiAngleCheckbox = document.getElementById('multi-angle-hillshade');
      const hillshadeOpacitySlider = document.getElementById('hillshade-opacity');
      const hillshadeOpacityValue = document.getElementById('hillshade-opacity-value');
      const contourSlider = document.getElementById('contour-slider');
      const contourValueDisplay = document.getElementById('contour-value');

      contourSlider.addEventListener('input', function() {
        const sliderValue = parseInt(this.value, 10);
        const interval    = sliderValueToContourInterval(sliderValue);
        contourValueDisplay.textContent = sliderValue === 0 ? 'None' : `${interval} ft`;
        updateContourLines(sliderValue);
      });

      // Heatmap controls
      const heatmapCheckbox = document.getElementById('waypoints-heatmap');
      
      // Replace your existing event listener with this
      const heatmapOpacitySlider = document.getElementById('heatmap-opacity');
      if (heatmapOpacitySlider) {
        heatmapOpacitySlider.addEventListener('input', function() {
          updateHeatmapOpacity();
        });
      }
      const heatmapOpacityValue = document.getElementById('heatmap-opacity-value');

      if (!multiAngleCheckbox || !hillshadeOpacitySlider || !hillshadeOpacityValue || !contourSlider || !contourValueDisplay) {
        console.error("Terrain control elements not found!");
        return;
      }
      
      // Create terrain layers
      createTerrainLayers();

      // Slope overlay (USGS 3DEP "Slope Map": grey flat, yellow gentle, red-brown steep)
      const slopeCheckbox = document.getElementById('slope-layer');
      const slopeOpacitySlider = document.getElementById('slope-opacity');
      const slopeOpacityValue = document.getElementById('slope-opacity-value');
      if (slopeCheckbox && slopeOpacitySlider && slopeOpacityValue) {
        slopeCheckbox.addEventListener('change', function() { toggleSlopeLayer(this.checked); });
        slopeOpacitySlider.addEventListener('input', function() {
          slopeOpacityValue.textContent = parseInt(this.value, 10) + '%';
          if (slopeLayer) slopeLayer.setOpacity(slopeLayerOpacity());
        });
        if (slopeCheckbox.checked) toggleSlopeLayer(true);   // already ticked (e.g. restored before the map was ready)
      }
      
      // Add event listeners
      multiAngleCheckbox.addEventListener('change', function() {
        toggleMultiAngleHillshade(this.checked);
      });
      
      // When user moves the hillshade opacity slider
      hillshadeOpacitySlider.addEventListener('input', function () {
        const transparencyValue = parseInt(this.value, 10);
        const opacityValue = (100 - transparencyValue) / 100; // Convert to opacity (0-1)
        
        // Update the display value
        hillshadeOpacityValue.textContent = transparencyValue + '%';
        
        // Update the layer opacity if it exists
        if (map && map.hasLayer(multiAngleHillshadeLayer)) {
          multiAngleHillshadeLayer.setOpacity(opacityValue);
        }
      });
      
      // When user moves the contour slider
      contourSlider.addEventListener('input', function () {
        const sliderValue = parseInt(this.value, 10);
        const interval = sliderValueToContourInterval(sliderValue);
        contourValueDisplay.textContent = sliderValue === 0 ? 'None' : `${interval} ft`;
        // Use setTimeout to prevent UI lag when dragging the slider
        clearTimeout(this.contourTimeout);
        this.contourTimeout = setTimeout(() => {
          updateContourLines(sliderValue);
        }, 50);
      });
      
      // ADD THESE NEW EVENT LISTENERS FOR HEATMAP CONTROLS
      
      // When user moves the heatmap opacity slider
      if (heatmapOpacitySlider) {
        // Remove any existing listeners to prevent duplicates
        heatmapOpacitySlider.removeEventListener('input', updateHeatmapOpacity);
        
        // Add the event listener
        heatmapOpacitySlider.addEventListener('input', function() {
          // Call immediately for responsive UI
          updateHeatmapOpacity();
          
          // Also call with a slight delay to ensure map has updated
          setTimeout(updateHeatmapOpacity, 50);
        });
        
        console.log("Heatmap opacity slider event listener attached");
      }

      // When user toggles the heatmap checkbox
      if (heatmapCheckbox) {
        heatmapCheckbox.addEventListener('change', function() {
          console.log("Heatmap checkbox toggled:", this.checked);
          toggleHeatmap(this.checked);
        });
      }

      // When user switches the heatmap's color style
      const heatmapGradientSelect = document.getElementById('heatmap-gradient-style');
      if (heatmapGradientSelect) {
        heatmapGradientSelect.addEventListener('change', function() {
          heatmapGradientStyle = this.value;
          resetHeatmapGradient();
        });
      }

      // ADD THESE NEW EVENT LISTENERS FOR CONTOUR COLOR AND LABELS
      const contourColorPicker = document.getElementById('contour-color');
      if (contourColorPicker) {
        contourColorPicker.addEventListener('input', function() {
          // Update contour lines with the new color
          const sliderValue = parseInt(document.getElementById('contour-slider').value, 10);
          if (sliderValue > 0) {
            updateContourLines(sliderValue);
          }
        });
      }
      
      console.log("Terrain controls initialized");
    }

    function createTerrainLayers() {
      console.log("Creating terrain layers...");
      
      try {
        // Multi-angle hillshade layer with fallback options
        try {
          multiAngleHillshadeLayer = L.tileLayer('https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}', {
            attribution: 'Esri World Hillshade',
            maxZoom: 19,
            maxNativeZoom: 16,
            noWrap: true,
            opacity: 0.7,
            pane: 'hillshadePane' // Change this from 'overlayPane' to 'hillshadePane'
          });
          
          console.log("Primary hillshade layer created");
        } catch (hillshadeError) {
          console.warn("Error creating primary hillshade layer:", hillshadeError);
          
          // Fallback to alternative hillshade source
          try {
            multiAngleHillshadeLayer = L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}', {
              attribution: 'USGS Shaded Relief',
              maxZoom: 19,
              opacity: 0.7,
              pane: 'hillshadePane' // Add this line here too
            });
            
            console.log("Fallback hillshade layer created");
          } catch (backupError) {
            console.error("Failed to create hillshade layer:", backupError);
            // Create a dummy layer to prevent errors when toggling
            multiAngleHillshadeLayer = L.layerGroup();
          }
        }
        
        // Initial contour layer setup with fallbacks
        try {
          if (typeof L.esri !== 'undefined' && L.esri.imageMapLayer) {
            // Set up a default contour rendering rule (10ft intervals)
            // AFTER: wrap Contour in a Colormap to recolor lines
            const orangeContourRule = {
              rasterFunction: "Colormap",
              rasterFunctionArguments: {
                // First, generate the contours
                Raster: {
                  rasterFunction: "Contour",
                  rasterFunctionArguments: {
                    ContourInterval: 10,
                    BaseContour: 0,
                    ZFactor: 1.0
                  }
                },
                // Then remap pixel values: [pixelValue, R, G, B, Alpha]
                // 0 = background (make it transparent)
                // 1 = regular contours → orange
                // 2 = index contours → orange
                Colormap: [
                  [0,   0,   0,   0,   0],    // fully transparent
                  [1, 255, 128,   0, 255],    // orange lines
                  [2, 255, 128,   0, 255]     // orange index lines
                ]
              },
              variableName: "Raster"
            };

            contourLayer = L.esri.imageMapLayer({
              url: "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer",
              renderingRule: orangeContourRule,
              opacity: 0.7,
              useCors: true,
              pane: 'contourPane'
            });

            
            console.log("Esri contour layer created");
          } else {
            
            // Fallback to WMS contour layer
            // Use WMS with proper parameters for better label visibility
            contourLayer = L.tileLayer.wms('https://basemap.nationalmap.gov/arcgis/services/USGSContours/MapServer/WMSServer', {
              layers: wmsLayer,
              format: 'image/png',
              transparent: true,
              version: '1.3.0',
              attribution: 'USGS Contours',
              // Remove custom style reference to use server default with labels
              styles: '',
              opacity: 0.7, // Increase opacity for better visibility
              // Add these parameters to improve label visibility
              format_options: 'antialias:true',
              exceptions: 'application/vnd.ogc.se_xml',
              className: 'orange-contours' // Add a class to target with CSS
            });

            

            console.log("WMS contour layer created");
          }
        } catch (contourError) {
          console.warn("Error creating contour layer:", contourError);
          
          // Create a fallback static contour layer
          try {
            contourLayer = L.tileLayer('https://stamen-tiles-{s}.a.ssl.fastly.net/terrain-lines/{z}/{x}/{y}{r}.{ext}', {
              attribution: 'Map tiles by <a href="http://stamen.com">Stamen Design</a>',
              subdomains: 'abcd',
              minZoom: 0,
              maxZoom: 19,
              ext: 'png',
              opacity: 0.5
            });
            
            console.log("Fallback static contour layer created");
          } catch (staticError) {
            console.error("Failed to create any contour layer:", staticError);
            // Create a dummy layer to prevent errors
            contourLayer = L.layerGroup();
          }
        }
        
        console.log("Terrain layers created successfully");
      } catch (error) {
        console.error("Critical error in terrain layer creation:", error);
      }
    }

    // ---- Slope overlay ----
    // Drawn by the USGS 3DEP elevation service itself (its "Slope Map" function), so it's available
    // anywhere the 3DEP elevation is (the US), at whatever zoom the map is at. Its own pane sits above
    // the basemap and hillshade but below contours, the heatmap and the cave markers.
    let slopeLayer = null;
    function slopeLayerOpacity() {
      const el = document.getElementById('slope-opacity');
      const transparency = el ? parseInt(el.value, 10) : 40;
      return (100 - (isNaN(transparency) ? 40 : transparency)) / 100;
    }
    function toggleSlopeLayer(enabled) {
      if (!map) return;   // applied once the map exists - see initializeTerrainControls()
      if (!enabled) {
        if (slopeLayer && map.hasLayer(slopeLayer)) map.removeLayer(slopeLayer);
        return;
      }
      if (!map.getPane('slopePane')) {
        map.createPane('slopePane');
        map.getPane('slopePane').style.zIndex = 260;
        map.getPane('slopePane').style.pointerEvents = 'none';
      }
      if (!slopeLayer) {
        if (typeof L.esri === 'undefined' || !L.esri.imageMapLayer) {
          console.warn('Slope layer unavailable: esri-leaflet did not load');
          return;
        }
        slopeLayer = L.esri.imageMapLayer({
          url: 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer',
          renderingRule: { rasterFunction: 'Slope Map' },
          opacity: slopeLayerOpacity(),
          useCors: true,
          pane: 'slopePane',
          attribution: 'Slope: USGS 3DEP'
        });
      }
      slopeLayer.setOpacity(slopeLayerOpacity());
      if (!map.hasLayer(slopeLayer)) slopeLayer.addTo(map);
    }

    // Update the toggleMultiAngleHillshade function to maintain proper z-index
    function toggleMultiAngleHillshade(enabled) {
      console.log("Toggling multi-angle hillshade:", enabled);
      
      if (!map || !multiAngleHillshadeLayer) {
        console.error("Map or hillshade layer not initialized!");
        return;
      }
      
      try {
        if (enabled) {
          // Add multi-angle hillshade layer on top of current basemap
          if (!map.hasLayer(multiAngleHillshadeLayer)) {
            multiAngleHillshadeLayer.addTo(map);
            
            // Get the current transparency value from the slider
            const transparencySlider = document.getElementById('hillshade-opacity');
            const transparencyValue = transparencySlider ? parseInt(transparencySlider.value, 10) : 25;
            const opacityValue = (100 - transparencyValue) / 100; // Convert to opacity (0-1)
            
            // Apply the opacity value
            multiAngleHillshadeLayer.setOpacity(opacityValue);
            
            // If we're on the hillshade basemap, hide the regular hillshade
            if (map.hasLayer(hillshadeLayer)) {
              hillshadeLayer.setOpacity(0); // Hide the regular hillshade
            }
          }
        } else {
          // Remove multi-angle hillshade layer
          if (map.hasLayer(multiAngleHillshadeLayer)) {
            map.removeLayer(multiAngleHillshadeLayer);
            
            // Restore regular hillshade if that's the selected basemap
            if (map.hasLayer(hillshadeLayer)) {
              hillshadeLayer.setOpacity(1);
            }
          }
        }
        
        console.log("Multi-angle hillshade toggled successfully");
      } catch (error) {
        console.error("Error toggling multi-angle hillshade:", error);
      }
    }

    // Update the contour interval conversion function
    function sliderValueToContourInterval(sliderValue) {
      // More precise mapping from slider positions to contour intervals
      const intervals = [
        0,     // 0 = No contours
        100,   // 1 = 100ft
        80,    // 2 = 80ft
        60,    // 3 = 60ft
        50,    // 4 = 50ft
        40,    // 5 = 40ft
        30,    // 6 = 30ft
        25,    // 7 = 25ft
        20,    // 8 = 20ft
        15,    // 9 = 15ft
        10,    // 10 = 10ft
        8,     // 11 = 8ft
        6,     // 12 = 6ft
        5,     // 13 = 5ft
        4,     // 14 = 4ft
        3,     // 15 = 3ft
        2.5,   // 16 = 2.5ft
        2,     // 17 = 2ft
        1.5,   // 18 = 1.5ft
        1,     // 19 = 1ft
        0.5,   // 20 = 0.5ft
        0.25   // 21 = 0.25ft
      ];
      
      return intervals[sliderValue];
    }

    // Add or remove contour layer based on slider
    function updateContourLines(sliderValue) {
      console.log("Updating contour lines with slider value:", sliderValue);
      
      if (!map) {
        console.error("Map not initialized!");
        return;
      }
      
      // Remove existing contour layer if present
      if (contourLayer && map.hasLayer(contourLayer)) {
        map.removeLayer(contourLayer);
        contourLayer = null;
      }
      
      // If sliderValue is 0 ("None"), exit now—no contours drawn
      if (sliderValue === 0) {
        return;
      }
      
      // Get the contour interval based on slider value
      const interval = sliderValueToContourInterval(sliderValue);
      currentContourInterval = interval;
      
      // Get user-selected contour color
      const contourColorEl = document.getElementById('contour-color');
      const contourColor = contourColorEl ? contourColorEl.value : '#FF8000'; // Default to orange
      
      console.log(`Setting up contour lines with ${interval}ft interval, color: ${contourColor}`);
      
      try {
        // Check if we have access to ESRI services
        if (typeof L.esri !== 'undefined' && typeof L.esri.imageMapLayer === 'function') {
          console.log("Using ESRI elevation service for contours");
          
          // Parse the selected color into RGB components
          let colorHex = contourColor.replace('#', '');
          const r = parseInt(colorHex.substring(0, 2), 16);
          const g = parseInt(colorHex.substring(2, 4), 16);
          const b = parseInt(colorHex.substring(4, 6), 16);
          
          // Set up the rendering rule for the contour lines with the user-selected color
          const customContourRule = {
            rasterFunction: "Colormap",
            rasterFunctionArguments: {
              // First, generate the contours
              Raster: {
                rasterFunction: "Contour",
                rasterFunctionArguments: {
                  ContourInterval: interval,
                  BaseContour: 0,
                  ZFactor: 1.0
                }
              },
              // Then remap pixel values: [pixelValue, R, G, B, Alpha]
              // 0 = background (make it transparent)
              // 1 = regular contours → custom color
              // 2 = index contours → slightly darker custom color
              Colormap: [
                [0,   0,   0,   0,   0],          // transparent
                [1,   r,   g,   b, 230],          // custom color with high opacity
                [2,   Math.max(0, r-40),  Math.max(0, g-40),  Math.max(0, b-40), 255]  // darker custom color
              ]
            },
            variableName: "Raster"
          };
          
          // Create the contour layer
          contourLayer = L.esri.imageMapLayer({
            url: "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer",
            renderingRule: customContourRule,
            opacity: 0.8,
            useCors: true,
            pane: 'contourPane'
          });
          
        } else {
          // Fallback to WMS contour service if ESRI is not available
          console.log("Falling back to WMS contour service");
          
          // Determine appropriate WMS layer based on interval
          let wmsLayer = 'contours';
          if (interval <= 5) wmsLayer = 'contours_fine';
          else if (interval <= 20) wmsLayer = 'contours_medium';
          
          // Create a custom CSS class name for the contours
          const customClass = 'custom-contours-' + Date.now();
          
          // Add a style element for our custom contour styling
          let styleEl = document.getElementById('dynamic-contour-styles');
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-contour-styles';
            document.head.appendChild(styleEl);
          }
          
          // Set the style to use our custom color
          styleEl.innerHTML = `
            .${customClass} path.leaflet-interactive {
              stroke: ${contourColor} !important;
              stroke-width: 1.5px !important;
              stroke-opacity: 0.9 !important;
            }
          `;
          
          contourLayer = L.tileLayer.wms('https://basemap.nationalmap.gov/arcgis/services/USGSContours/MapServer/WMSServer', {
            layers: wmsLayer,
            format: 'image/png',
            transparent: true,
            version: '1.3.0',
            attribution: 'USGS Contours',
            styles: '',
            opacity: 0.8,
            format_options: 'antialias:true',
            exceptions: 'application/vnd.ogc.se_xml',
            className: customClass,
            pane: 'contourPane'
          });
        }
        
        // Add the contour layer to the map
        if (contourLayer) {
          contourLayer.addTo(map);
          
          // Ensure contour layer is in the right z-index
          if (contourLayer.setZIndex && map.getPane('contourPane')) {
            map.getPane('contourPane').style.zIndex = 450;
          }
          
          console.log("Contour layer added to map");
        }
      } catch (error) {
        console.error("Error creating contour layer:", error);
        
        // Add a more robust fallback option
        try {
          console.log("Attempting to use stamen terrain lines as fallback");
          
          // Create a dynamic style for the fallback
          let styleEl = document.getElementById('dynamic-contour-styles');
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-contour-styles';
            document.head.appendChild(styleEl);
          }
          
          // Apply custom color to the fallback layer
          styleEl.innerHTML = `
            .stamen-terrain-contour-custom path {
              stroke: ${contourColor} !important;
              stroke-width: 1.5px !important;
              stroke-opacity: 0.8 !important;
            }
          `;
          
          contourLayer = L.tileLayer('https://stamen-tiles-{s}.a.ssl.fastly.net/terrain-lines/{z}/{x}/{y}{r}.{ext}', {
            attribution: 'Map tiles by <a href="http://stamen.com">Stamen Design</a>',
            subdomains: 'abcd',
            minZoom: 0,
            maxZoom: 19,
            ext: 'png',
            opacity: 0.6,
            pane: 'contourPane',
            className: 'stamen-terrain-contour-custom'
          }).addTo(map);
        } catch (fallbackError) {
          console.error("All contour options failed:", fallbackError);
        }
      }
    }

    // Initialize slider event listener
    const contourSlider = document.getElementById('contour-slider');
    const contourValueDisplay = document.getElementById('contour-value');
    contourSlider.addEventListener('input', function () {
      const sliderValue = parseInt(this.value, 10);
      const interval = sliderValueToContourInterval(sliderValue);
      contourValueDisplay.textContent = sliderValue === 0 ? 'None' : `${interval} ft`;
      // Use setTimeout to prevent UI lag when dragging the slider
      clearTimeout(this.contourTimeout);
      this.contourTimeout = setTimeout(() => {
        updateContourLines(sliderValue);
      }, 50);
    });

    // Map icons by cave type and status
    const mapIcons = {
      landCave: {
        icon: null,
        color: '#1a9641'
      },
      underwaterCave: {
        icon: null,
        color: '#2c7fb8'
      },
      commercial: {
        color: '#f46d43'
      },
      government: {
        color: '#7b3294'
      },
      private: {
        color: '#d53e4f'
      }
    };

    // Radius (px) every cave marker is drawn at - adjustable via the
    // "Marker Size" slider under Show Waypoints. Read by every spot that
    // creates an L.circleMarker for a cave, and applied live to markers
    // already on the map (see the waypoint-size slider listener below)
    // rather than requiring a full reload.
    let waypointMarkerRadius = 7;

    // Initialize the Leaflet map
    function initializeMap() {
      console.log("Initializing map...");
      
      // Check if Leaflet is loaded
      if (typeof L === 'undefined') {
        console.error("Leaflet library is not loaded. Attempting to load it now...");
        
        // Try to load Leaflet dynamically
        const leafletScript = document.createElement('script');
        leafletScript.src = "/js/vendor/leaflet-1.9.4/leaflet.js";
        document.head.appendChild(leafletScript);
        
        // Try again after script loads
        leafletScript.onload = function() {
          console.log("Leaflet loaded dynamically. Retrying map initialization...");
          setTimeout(initializeMap, 100);
        };
        
        return;
      }
      
      if (map) {
        console.log("Map already initialized");
        return; // Map already initialized
      }
      
      // Check if the container exists
      const mapContainer = document.getElementById('map-container');
      if (!mapContainer) {
        console.error("Map container not found!");
        return;
      }
      
      // Make sure container has height
      if (mapContainer.clientHeight < 100) {
        console.warn("Map container has insufficient height. Setting minimum height.");
        mapContainer.style.height = "700px";
      }
      
      // Create the map with default view of Florida
      try {
        map = L.map('map-container').setView([29.0, -82.5], 7);
        // The first time someone opens a cave's popup, Clippy explains it and its Click to Move button
        map.on('popupopen', function(e) {
          const node = e.popup && e.popup.getElement && e.popup.getElement();
          if (node && node.querySelector('.cave-popup') && window.FCSTips && FCSTips.onContext) FCSTips.onContext('cave-popup');
        });
        
        // Set up custom panes with proper z-index values
        setupMapPanes();
        
        console.log("Map created successfully:", map);
      } catch (error) {
        console.error("Error creating map:", error);
        return;
      }

      // Add after map is created in initializeMap function
      const searchBtn = document.getElementById('search-btn');
      if (searchBtn) {
        searchBtn.addEventListener('click', searchCave);
      }

      const clearSearchBtn = document.getElementById('clear-search-btn');
      if (clearSearchBtn) {
        clearSearchBtn.addEventListener('click', clearSearch);
      }

      // Also add event listener for Enter key in search input
      const searchInput = document.getElementById('cave-search');
      if (searchInput) {
        searchInput.addEventListener('keypress', function(e) {
          if (e.key === 'Enter') {
            searchCave();
          }
        });

        // Add this new code here to detect when search field is cleared
        searchInput.addEventListener('input', function() {
          // If the search field becomes empty, reload all caves
          if (this.value.trim() === '') {
            clearSearch();
          }
        });
      }
      
      // Create base layers with error handling
      try {
        // Base layers
        satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
          attribution: 'Imagery © Esri',
          maxZoom: 19,
          pane: 'basemapPane' // Use our custom pane
        });
        
        topoLayer = L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}', {
          attribution: 'USGS Topo',
          maxZoom: 19, // 16 is the max zoom for this layer
          maxNativeZoom: 16,
          noWrap: true,
          pane: 'basemapPane' // Use our custom pane
        });
        
        hillshadeLayer = L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}', {
          attribution: 'USGS Shaded Relief',
          maxZoom: 19, // 16 is the max zoom for this layer
          maxNativeZoom: 16,
          noWrap: true,
          pane: 'basemapPane' // Use our custom pane
        });

        // Street-map basemap. tile.openstreetmap.org's own tile usage
        // policy blocks any production site/app embedding it directly
        // (HTTP 403, "App is not following the tile usage policy"), and
        // CARTO's basemap service - the first replacement tried here -
        // started requiring a free API key in August 2026 (keyless
        // requests now come back watermarked "API KEY REQUIRED"). Esri's
        // World Street Map is the same free, keyless ArcGIS Online service
        // as satelliteLayer above, just a different layer - already proven
        // to work on this site with no API key, no account, and no usage
        // policy blocking direct embedding.
        osmLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
          attribution: '© Esri',
          maxZoom: 19,
          pane: 'basemapPane' // Use our custom pane
        });

        console.log("Base layers created successfully");
      } catch (error) {
        console.error("Error creating base layers:", error);
      }

      // Add the default satellite layer to the map with error handling
      try {
        satelliteLayer.addTo(map);
        console.log("Satellite layer added to map");
        
        // Set the active class on the satellite button
        document.getElementById('satellite-basemap').classList.add('active');
        document.getElementById('topo-basemap').classList.remove('active');
        document.getElementById('hillshade-basemap').classList.remove('active');
        document.getElementById('osm-basemap').classList.remove('active');
      } catch (error) {
        console.error("Error adding satellite layer:", error);
      }
      
      // Create a layer for caves
      try {
        cavesLayer = L.layerGroup().addTo(map);
        console.log("Caves layer created and added to map");
      } catch (error) {
        console.error("Error creating caves layer:", error);
      }
      
      // Load cave data to the map
      try {
        loadCavesToMap();
        console.log("Loaded caves to map");
      } catch (error) {
        console.error("Error loading caves to map:", error);
      }

      // Add this inside the initializeMap function, near the end
      console.log("Leaflet.heat available:", typeof L.heatLayer === 'function');
      
      // Attach event listeners for basemap switching
      attachBasemapSwitchers();
      
      console.log("Map initialization complete");

      // Initialize terrain controls directly after map creation
      setTimeout(function() {
        initializeTerrainControls();
        initializeLabelControls(); 
        initializeCaveMaps();
      }, 500);
      
      // NEW CODE: Initialize heatmap after map and terrain controls are set up
      setTimeout(function() {
        initializeHeatmap();
        if (window.ReportedSinkholes) ReportedSinkholes.init({ getMap: () => map });
        // Geology, conservation lands, springsheds and the aquifer's water level (js/data-layers.js)
        if (window.DataLayers) DataLayers.init({ getMap: () => map });
        if (window.CountyCounts) CountyCounts.init({ getMap: () => map, getCaves: () => cavesLayer });

        // If checkbox is checked on page load, show the heatmap
        const heatmapCheckbox = document.getElementById('waypoints-heatmap');
        if (heatmapCheckbox && heatmapCheckbox.checked) {
          toggleHeatmap(true);
        }

        // Apply this account's saved display settings (basemap, waypoint
        // visibility/size, hillshade/heatmap/contour toggles and
        // opacities, label size/transparency) now that every layer those
        // settings touch has actually been created above - doing this any
        // earlier would silently no-op on whichever layer isn't ready yet
        // (multiAngleHillshadeLayer in particular has no lazy-init of its
        // own, unlike the heatmap).
        loadMapPreferences();
      }, 1000);

      // Attach filter change events to re-apply filters when dropdowns are changed
      document.getElementById('map-filter-county').addEventListener('change', applyMapFilters);
      document.getElementById('map-filter-type').addEventListener('change', applyMapFilters);
      document.getElementById('map-filter-status').addEventListener('change', applyMapFilters);
      document.getElementById('map-filter-map-status').addEventListener('change', applyMapFilters);

      // Show/hide every cave marker at once, independent of the heatmap -
      // cavesLayer keeps all its markers either way (clearLayers/addLayer
      // from applyMapFilters etc. work the same whether or not the group
      // is currently attached to the map), this just toggles whether the
      // group itself is drawn.
      const waypointsCheckbox = document.getElementById('toggle-waypoints');
      if (waypointsCheckbox) {
        waypointsCheckbox.addEventListener('change', function() {
          toggleWaypoints(this.checked);
        });
      }

      // Resizes every cave marker already on the map live, instead of
      // reloading them, by calling setRadius() directly on each
      // L.circleMarker in cavesLayer - cheap even with thousands of
      // markers, and new markers created afterward already pick up
      // waypointMarkerRadius at creation time.
      const waypointSizeSlider = document.getElementById('waypoint-size');
      const waypointSizeValue = document.getElementById('waypoint-size-value');
      if (waypointSizeSlider) {
        waypointSizeSlider.addEventListener('input', function() {
          waypointMarkerRadius = parseInt(this.value, 10);
          if (waypointSizeValue) waypointSizeValue.textContent = waypointMarkerRadius;
          if (cavesLayer) {
            cavesLayer.eachLayer(function(layer) {
              if (typeof layer.setRadius === 'function') layer.setRadius(waypointMarkerRadius);
            });
          }
        });
      }

      // 📍 Add user location tracking, compass, and scale bar
      try {
        // Add scale bar (bottom-left corner)
        L.control.scale({ imperial: true, metric: true, position: 'bottomleft' }).addTo(map);

        // 3D terrain view: "3D" button under the zoom control. Shows the
        // whole map view or a box the user drags, with the caves currently
        // shown on the map (after filters) as coloured pins.
        // (and, while a Sink Scan's results are open, its possible sinkholes too)
        var sinkScan = null, waterScan = null;
        function water3D() { return waterScan && waterScan.water3D ? waterScan.water3D() : null; }
        function caveMarkers3D() {
          const out = [];
          if (!cavesLayer) return out;
          cavesLayer.eachLayer(function(layer) {
            if (!layer.getLatLng) return;
            const ll = layer.getLatLng();
            out.push({ lat: ll.lat, lng: ll.lng, color: layer.options.fillColor, label: layer.caveName || '' });
          });
          return out;
        }
        if (window.Terrain3D) {
          var terrainOptions = {
            getMarkers: function() {
              return caveMarkers3D().concat(sinkScan && sinkScan.pins ? sinkScan.pins() : []);
            },
            // Water Scan's streams, lakes and ponds, drawn on the terrain
            getWater: water3D,
            // Basemaps that can be draped over the 3D terrain
            getBasemaps: function() {
              return [['Satellite Imagery', satelliteLayer], ['USGS Topo Map', topoLayer], ['USGS DEM Hillshade', hillshadeLayer], ['Street Map', osmLayer]]
                .filter(function(pair) { return pair[1] && pair[1]._url; })
                .map(function(pair) {
                  return { label: pair[0], url: pair[1]._url, options: pair[1].options, active: map.hasLayer(pair[1]) };
                });
            }
          };
          Terrain3D.attachControl(map, terrainOptions);
        }
        // Sinkhole scan, for everyone. Every cave in the database counts as "already known" (not just
        // the ones the map's filters are currently showing), so a scan never offers a cave already on record.
        if (window.SinkholeScan) {
          sinkScan = SinkholeScan.attachControl(map, {
            // "View in 3D" shows the same cave pins and basemaps as the map's own 3D button
            // (the scan adds its own results)
            getMarkers: caveMarkers3D,
            getWater: water3D,
            getBasemaps: function() { return terrainOptions ? terrainOptions.getBasemaps() : []; },
            getCaves: function() {
              var out = [];
              (caveDataStore || []).forEach(function(c) {
                out.push({ id: c.id, name: c.name, lat: parseFloat(c.latitude != null ? c.latitude : c.lat), lng: parseFloat(c.longitude != null ? c.longitude : c.lng) });
                // each extra entrance counts as a known spot too
                (Array.isArray(c.entrances) ? c.entrances : []).forEach(function(e) {
                  if (e && e.latitude != null && e.longitude != null) out.push({ id: c.id, name: c.name, lat: parseFloat(e.latitude), lng: parseFloat(e.longitude) });
                });
              });
              return out;
            }
          });
        }
        // Water scan (streams, rivers, lakes, ponds from the LiDAR DEM). Added right after Sink Scan,
        // so its button sits directly under the Sink Scan button.
        // Its "View in 3D" shows the caves and any Sink Scan results too.
        if (window.WaterScan) waterScan = WaterScan.attachControl(map, {
          getMarkers: function() { return terrainOptions ? terrainOptions.getMarkers() : caveMarkers3D(); },
          getBasemaps: function() { return terrainOptions ? terrainOptions.getBasemaps() : []; }
        });
        // Measure: distance, area and an elevation profile, for everyone (js/map-tools.js)
        if (window.MapTools) MapTools.attachControl(map);

        // Create a custom location control
        const locationControl = L.Control.extend({
          options: {
            position: 'bottomright'
          },
          onAdd: function() {
            const container = L.DomUtil.create('div', 'leaflet-bar leaflet-control');
            container.innerHTML = '<a href="#" title="Show My Location" id="location-control-btn" style="font-weight: bold; background-color: #4b86b4; color: white; width: 44px; height: 44px; line-height: 44px; font-size: 24px; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 4px rgba(0,0,0,0.3);">📍</a>';
            
            // Add tracking state
            container.isTracking = false;
            
            container.onclick = function(e) {
              e.preventDefault();
              e.stopPropagation();
              
              this.isTracking = !this.isTracking;
              const btn = document.getElementById('location-control-btn');
              
              if (this.isTracking) {
                // Start tracking
                btn.style.backgroundColor = '#1a9641'; // Green for active
                map.locate({ 
                  setView: true, 
                  watch: true, 
                  maxZoom: 19,
                  enableHighAccuracy: true
                });
              } else {
                // Stop tracking
                btn.style.backgroundColor = '#4b86b4'; // Blue for inactive
                map.stopLocate();
              }
              
              return false;
            };
            
            return container;
          }
        });
        
        // Add the control to the map
        const locControl = new locationControl();
        map.addControl(locControl);

        // Global user location marker with heading indicator
        window.userLocationMarker = L.marker([0, 0], {
          icon: L.divIcon({
            className: 'user-location-marker',
            html: '<div class="location-dot"></div><div class="location-heading"></div>',
            iconSize: [24, 24],
            iconAnchor: [12, 12]
          })
        });

        // Add coordinate tracker in bottom-left
        const coordDisplay = L.control({ position: 'bottomleft' });
        coordDisplay.onAdd = function () {
          const div = L.DomUtil.create('div', 'leaflet-coord-display');
          div.style.background = 'white';
          div.style.padding = '5px';
          div.style.fontSize = '12px';
          div.style.border = '1px solid #ccc';
          div.id = 'mouse-coordinates';
          div.textContent = 'Lat: —, Lng: —';
          return div;
        };
        coordDisplay.addTo(map);

        map.on('mousemove', function (e) {
          const { lat, lng } = e.latlng;
          document.getElementById('mouse-coordinates').textContent = `Lat: ${lat.toFixed(6)}, Lng: ${lng.toFixed(6)}`;
        });

        // Add custom styling for the location marker
        const userMarkerStyle = document.createElement('style');
        userMarkerStyle.innerHTML = `
          .user-location-marker {
            position: relative;
          }
          .location-dot {
            position: absolute;
            width: 12px;
            height: 12px;
            background-color: #4b86b4;
            border: 2px solid white;
            border-radius: 50%;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            box-shadow: 0 0 0 2px rgba(0,0,0,0.2);
          }
          .location-heading {
            position: absolute;
            width: 0;
            height: 0;
            border-left: 8px solid transparent;
            border-right: 8px solid transparent;
            border-bottom: 16px solid rgba(75, 134, 180, 0.7);
            top: 50%;
            left: 50%;
            transform: translate(-50%, -25%) rotate(0deg);
            transform-origin: center bottom;
            display: none;
          }
          .has-heading .location-heading {
            display: block;
          }
        `;
        document.head.appendChild(userMarkerStyle);

        // Enhanced location event handlers
        map.on('locationfound', function(e) {
          // Add marker to map if not already added
          if (!map.hasLayer(window.userLocationMarker)) {
            window.userLocationMarker.addTo(map);
          }
          
          // Update position
          window.userLocationMarker.setLatLng(e.latlng);
          
          // Update accuracy circle
          if (!window.locationAccuracyCircle) {
            window.locationAccuracyCircle = L.circle(e.latlng, {
              radius: e.accuracy/2,
              weight: 1,
              color: '#4b86b4',
              fillColor: '#4b86b4',
              fillOpacity: 0.15
            }).addTo(map);
          } else {
            window.locationAccuracyCircle.setLatLng(e.latlng);
            window.locationAccuracyCircle.setRadius(e.accuracy/2);
          }
          
          // Update heading indicator if available
          if (e.heading !== null && e.heading !== undefined) {
            const markerElement = window.userLocationMarker.getElement();
            if (markerElement) {
              const headingElement = markerElement.querySelector('.location-heading');
              if (headingElement) {
                headingElement.style.transform = `translate(-50%, -25%) rotate(${e.heading}deg)`;
                markerElement.classList.add('has-heading');
              }
            }
          }
        });

        map.on('locationerror', function(e) {
          console.warn("Location error:", e.message);
          alert("Unable to access your location. Please check location permissions.");
          
          // Reset tracking state if there's an error
          const btn = document.getElementById('location-control-btn');
          if (btn) btn.style.backgroundColor = '#4b86b4';
          
          // Remove location layers
          if (map.hasLayer(window.userLocationMarker)) map.removeLayer(window.userLocationMarker);
          if (window.locationAccuracyCircle && map.hasLayer(window.locationAccuracyCircle)) {
            map.removeLayer(window.locationAccuracyCircle);
          }
        });

        console.log("User location + compass + scale bar initialized with toggle button.");
      } catch (geoError) {
        console.warn("Error initializing location tracking:", geoError);
      }
    }

    // Function to setup custom map panes with specific z-indices
    function setupMapPanes() {
      // Base map layer - lowest
      map.createPane('basemapPane');
      map.getPane('basemapPane').style.zIndex = 200;
      
      // Hillshade layer - above base maps
      map.createPane('hillshadePane');
      map.getPane('hillshadePane').style.zIndex = 250;
      
      // Contour layer - between hillshade and heatmap
      map.createPane('contourPane');
      map.getPane('contourPane').style.zIndex = 350;
      
      // Heatmap layer - above contours
      map.createPane('heatmapPane'); 
      map.getPane('heatmapPane').style.zIndex = 400;
      
      // Make sure default marker pane is above all of these
      map.getPane('markerPane').style.zIndex = 600;
      map.getPane('tooltipPane').style.zIndex = 650;
      map.getPane('popupPane').style.zIndex = 700;
      
      console.log("Custom map panes created with proper z-index values");
    }

    // Separate function to attach basemap switchers to avoid errors
    function attachBasemapSwitchers() {
      try {
        const satelliteBtn = document.getElementById('satellite-basemap');
        const topoBtn = document.getElementById('topo-basemap');
        const hillshadeBtn = document.getElementById('hillshade-basemap');
        const osmBtn = document.getElementById('osm-basemap');

        if (satelliteBtn) {
          satelliteBtn.addEventListener('click', function() {
            switchBasemap('satellite');
          });
        }

        if (topoBtn) {
          topoBtn.addEventListener('click', function() {
            switchBasemap('topo');
          });
        }

        if (hillshadeBtn) {
          hillshadeBtn.addEventListener('click', function() {
            switchBasemap('hillshade');
          });
        }

        if (osmBtn) {
          osmBtn.addEventListener('click', function() {
            switchBasemap('osm');
          });
        }

        console.log("Basemap switcher event listeners attached");
      } catch (error) {
        console.error("Error attaching basemap switcher event listeners:", error);
      }
    }
    
    // Switch between different basemap layers
    function switchBasemap(type) {
      console.log("Switching basemap to:", type);
      
      if (!map) {
        console.error("Map not initialized!");
        return;
      }
      
      // Get current state of terrain controls
      const multiAngleHillshadeCheckbox = document.getElementById('multi-angle-hillshade');
      const wasHillshadeActivelyEnabled = multiAngleHillshadeCheckbox ? multiAngleHillshadeCheckbox.checked : false;
      
      // Get the current transparency value from the slider
      const transparencySlider = document.getElementById('hillshade-opacity');
      const transparencyValue = transparencySlider ? parseInt(transparencySlider.value, 10) : 25;
      const opacityValue = (100 - transparencyValue) / 100; // Convert to opacity (0-1)
      
      // Remove all base layers with error handling
      try {
        if (map.hasLayer(satelliteLayer)) map.removeLayer(satelliteLayer);
        if (map.hasLayer(topoLayer)) map.removeLayer(topoLayer);
        if (map.hasLayer(hillshadeLayer)) map.removeLayer(hillshadeLayer);
        if (map.hasLayer(osmLayer)) map.removeLayer(osmLayer);
      } catch (error) {
        console.error("Error removing existing layers:", error);
      }
      
      // Add the selected base layer with error handling
      try {
        switch (type) {
          case 'satellite':
            satelliteLayer.addTo(map);
            document.getElementById('satellite-basemap').classList.add('active');
            document.getElementById('topo-basemap').classList.remove('active');
            document.getElementById('hillshade-basemap').classList.remove('active');
            document.getElementById('osm-basemap').classList.remove('active');

            // If multi-angle hillshade was enabled, keep it enabled with the custom opacity
            if (wasHillshadeActivelyEnabled && multiAngleHillshadeCheckbox) {
              multiAngleHillshadeCheckbox.checked = true;
              if (map.hasLayer(multiAngleHillshadeLayer)) {
                multiAngleHillshadeLayer.setOpacity(opacityValue);
              } else {
                toggleMultiAngleHillshade(true); // This will apply the correct opacity
              }
            } else if (multiAngleHillshadeCheckbox) {
              multiAngleHillshadeCheckbox.checked = false;
              toggleMultiAngleHillshade(false);
            }
            console.log("Switched to satellite layer");
            break;
            
          case 'topo':
            topoLayer.addTo(map);
            document.getElementById('satellite-basemap').classList.remove('active');
            document.getElementById('topo-basemap').classList.add('active');
            document.getElementById('hillshade-basemap').classList.remove('active');
            document.getElementById('osm-basemap').classList.remove('active');

            // If multi-angle hillshade was enabled, keep it enabled with the custom opacity
            if (wasHillshadeActivelyEnabled && multiAngleHillshadeCheckbox) {
              multiAngleHillshadeCheckbox.checked = true;
              if (map.hasLayer(multiAngleHillshadeLayer)) {
                multiAngleHillshadeLayer.setOpacity(opacityValue);
              } else {
                toggleMultiAngleHillshade(true); // This will apply the correct opacity
              }
            } else if (multiAngleHillshadeCheckbox) {
              multiAngleHillshadeCheckbox.checked = false;
              toggleMultiAngleHillshade(false);
            }
            console.log("Switched to topo layer");
            break;
            
          case 'hillshade':
            hillshadeLayer.addTo(map);
            document.getElementById('satellite-basemap').classList.remove('active');
            document.getElementById('topo-basemap').classList.remove('active');
            document.getElementById('hillshade-basemap').classList.add('active');
            document.getElementById('osm-basemap').classList.remove('active');

            // When switching to hillshade, ENABLE multi-angle hillshade by default with higher opacity
            if (multiAngleHillshadeCheckbox) {
              multiAngleHillshadeCheckbox.checked = true;
              if (map.hasLayer(multiAngleHillshadeLayer)) {
                multiAngleHillshadeLayer.setOpacity(opacityValue);
              } else {
                toggleMultiAngleHillshade(true);
              }
            }
            console.log("Switched to hillshade layer");
            break;

          case 'osm':
            osmLayer.addTo(map);
            document.getElementById('satellite-basemap').classList.remove('active');
            document.getElementById('topo-basemap').classList.remove('active');
            document.getElementById('hillshade-basemap').classList.remove('active');
            document.getElementById('osm-basemap').classList.add('active');

            // If multi-angle hillshade was enabled, keep it enabled with the custom opacity
            if (wasHillshadeActivelyEnabled && multiAngleHillshadeCheckbox) {
              multiAngleHillshadeCheckbox.checked = true;
              if (map.hasLayer(multiAngleHillshadeLayer)) {
                multiAngleHillshadeLayer.setOpacity(opacityValue);
              } else {
                toggleMultiAngleHillshade(true); // This will apply the correct opacity
              }
            } else if (multiAngleHillshadeCheckbox) {
              multiAngleHillshadeCheckbox.checked = false;
              toggleMultiAngleHillshade(false);
            }
            console.log("Switched to OSM layer");
            break;

          default:
            console.error("Unknown basemap type:", type);
            // Fall back to satellite as default
            satelliteLayer.addTo(map);
            document.getElementById('satellite-basemap').classList.add('active');
            document.getElementById('topo-basemap').classList.remove('active');
            document.getElementById('hillshade-basemap').classList.remove('active');
            document.getElementById('osm-basemap').classList.remove('active');
        }
        
        // Reapply contour lines if they were enabled
        const contourSliderValue = document.getElementById('contour-slider')?.value || 0;
        if (contourSliderValue > 0) {
          updateContourLines(contourSliderValue);
        }
        
      } catch (error) {
        console.error("Error adding new base layer:", error);
      }
    }
    
    function loadCavesToMap() {
      // Clear existing caves layer
      cavesLayer.clearLayers();

      // Update heatmap if it exists (a problem there mustn't stop the
      // markers below from coming back)
      try {
      if (map && heatmapLayer) {
        // Remove old heatmap layer if it's on the map
        if (map.hasLayer(heatmapLayer)) {
          map.removeLayer(heatmapLayer);
        }
        
        // Reinitialize heatmap with updated data
        initializeHeatmap();
        
        // If checkbox is checked, add the new heatmap layer
        const heatmapCheckbox = document.getElementById('waypoints-heatmap');
        if (heatmapCheckbox && heatmapCheckbox.checked) {
          heatmapLayer.addTo(map);

          // Reuses the same opacity-applying logic the opacity slider
          // itself uses (setHeatmapOpacity()'s multi-method fallback
          // chain, since L.heatLayer has no native setOpacity()) instead
          // of duplicating it here with an unguarded, inverted
          // calculation that threw and aborted this function before it
          // ever reached applyMapFilters() below - silently breaking
          // marker refresh any time this ran with the heatmap already
          // checked (e.g. right after logging back in with it saved as
          // part of this account's map display preferences).
          updateHeatmapOpacity();
        }
      }
      } catch (err) { console.error('Updating the heatmap failed:', err); }

      // Apply current filters and add markers to the map
      applyMapFilters();
    }

    // Add this function right before or after your applyMapFilters function
    function styleTooltips() {
      // Find all tooltip elements and apply styles
      document.querySelectorAll('.leaflet-tooltip.cave-label-tooltip').forEach(function(tooltip) {
        tooltip.style.backgroundColor = 'rgba(255, 255, 255, 0.7)';
        tooltip.style.fontSize = '10px';
      });
    }
    
    // Apply filters to the map
    function applyMapFilters() {
      // Clear existing markers
      cavesLayer.clearLayers();
      
      // Get filter values
      const countyFilter = document.getElementById('map-filter-county').value;
      const typeFilter = document.getElementById('map-filter-type').value;
      const statusFilter = document.getElementById('map-filter-status').value;
      const mapStatusFilter = document.getElementById('map-filter-map-status').value;

      // Filter the cave data
      let filteredCaves = [...caveDataStore]; // Create a copy to avoid modifying the original

      if (activeSubmissionId) {
        // Filter by active submission if one is selected
        filteredCaves = filteredCaves.filter(cave => cave.submissionId === activeSubmissionId);
      }

      if (countyFilter !== 'all') {
        filteredCaves = filteredCaves.filter(cave => resolveCaveStateAndCounty(cave).county === countyFilter);
      }
      
      if (typeFilter !== 'all') {
        // Filter by cave type
        if (typeFilter === 'land') {
          filteredCaves = filteredCaves.filter(cave => String(cave.type || '').includes('Land'));
        } else if (typeFilter === 'underwater') {
          filteredCaves = filteredCaves.filter(cave => String(cave.type || '').includes('Underwater'));
        }
      }
      
      if (statusFilter !== 'all') {
        // Filter by entry status
        filteredCaves = filteredCaves.filter(cave => cave.entryStatus === statusFilter);
      }

      if (mapStatusFilter === 'unmapped') {
        // No map on file yet - either explicitly marked 'U' (Unmapped) or
        // never given a map type at all. Same definition as the
        // Statistics page's "Unmapped Caves" count, plus caves that have
        // no mapType set, since those need surveying just as much.
        filteredCaves = filteredCaves.filter(cave => !cave.mapType || cave.mapType === 'U');
      }

      // Add filtered caves to the map. One cave whose marker can't be built
      // (an odd value in its record) is skipped, not the rest of the map.
      const addCaveMarker = (cave) => {
        // Determine marker color based on cave type and entry status
        let markerColor = String(cave.type || '').includes('Underwater') ? 
          mapIcons.underwaterCave.color : mapIcons.landCave.color;
          
        if (cave.entryStatus === 'C') {
          markerColor = mapIcons.commercial.color;
        } else if (['G', 'K'].includes(cave.entryStatus)) {
          markerColor = mapIcons.government.color;
        } else if (['P', 'F', 'R'].includes(cave.entryStatus)) {
          markerColor = mapIcons.private.color;
        }
        
        // Validate coordinates
        const lat = parseFloat(cave.lat);
        const lng = parseFloat(cave.lng);

        const isValid = (
          !isNaN(lat) &&
          !isNaN(lng) &&
          lat >= -90 && lat <= 90 &&
          lng >= -180 && lng <= 180
        );

        if (!isValid) {
          console.warn(`Skipping cave ${cave.id} due to invalid coordinates:`, cave.lat, cave.lng);
          return;
        }

        // Create marker
        const marker = L.circleMarker([lat, lng], {
          radius: waypointMarkerRadius,
          fillColor: markerColor,
          color: '#000000',
          weight: 1,
          opacity: 1,
          fillOpacity: 0.6
        });
        // Read by the 3D terrain view to label this cave's pin
        marker.caveName = cave.name || cave.id || '';

        
        // Add popup with cave info
        // Enhanced popup with all available data
        //
        // Every cave field below ultimately traces back to proposedData on
        // a member's submission (POST /api/pending-submissions), which is
        // stored and, once approved, merged into the live cave record with
        // no field-level restriction on content - so any field, not just
        // the obviously-freetext ones, could carry an HTML/script payload.
        // Since this whole block is handed to Leaflet's bindPopup()/
        // bindTooltip() as a raw HTML string (rendered via innerHTML), every
        // interpolated value is escaped with escapeStatsHtml() before it
        // goes in, the same helper already used for user-derived text
        // elsewhere in this file (e.g. the submission review cards, which
        // is why THIS view - the one place that was missed - could show a
        // payload that had already passed review looking harmless there).
        const entryStatusText = escapeStatsHtml(entryStatusOptions.find(option => option.code === cave.entryStatus)?.label || cave.entryStatus);

        // Format equipment codes
        const equipmentText = escapeStatsHtml(cave.equipment && Array.isArray(cave.equipment) && cave.equipment.length > 0
          ? cave.equipment.map(code => {
              const equipmentOptions = {
                'B': 'Boat/Flotation', 'D': 'Diving Gear', 'H': 'Handline', 'K': 'Kneepads',
                'L': 'Ladder', 'N': 'Normal Gear', 'R': 'Rope', 'S': 'Shovel/Dig',
                'W': 'Wetsuit', 'X': 'Special Equipment'
              };
              return `${code} - ${equipmentOptions[code] || code}`;
            }).join(', ')
          : 'None specified');

        // Format exploration possibilities
        const explorationText = escapeStatsHtml(cave.exploration && Array.isArray(cave.exploration) && cave.exploration.length > 0
          ? cave.exploration.map(code => {
              const explorationOptions = {
                'B': 'Blind Pit', 'C': 'Climb/Bolt', 'D': 'Possible Dig', 'E': 'Explosive Application',
                'N': 'No Chance', 'S': 'Extend Penetration', 'T': 'Too Tight', 'W': 'Water Too High'
              };
              return `${code} - ${explorationOptions[code] || code}`;
            }).join(', ')
          : 'None specified');

        // Format hazards
        let hazardsText = 'None reported';
        if (cave.hazards) {
          const hazardsList = [];
          if (cave.hazards.badAir) hazardsList.push('Bad Air');
          if (cave.hazards.unstable) hazardsList.push('Unstable Structure');
          if (cave.hazards.casualties) hazardsList.push('Known Casualties');
          if (cave.hazards.histoplasmosis) hazardsList.push('Histoplasmosis');
          hazardsText = hazardsList.length > 0 ? hazardsList.join(', ') : 'None reported';
          if (cave.hazards.notes) hazardsText += ` (${cave.hazards.notes})`;
        }
        hazardsText = escapeStatsHtml(hazardsText);
        // a cave with a hazard gets its popup in the hazard colour (see .hazard-popup in styles.css)
        const hazardous = caveHasHazard(cave);

        const safeName = escapeStatsHtml(cave.name);
        const safeType = escapeStatsHtml(cave.type);
        const safeEntryStatus = escapeStatsHtml(cave.entryStatus);
        const safeOwnerInfo = escapeStatsHtml(cave.ownerInfo || 'N/A');
        const websiteLink = caveWebsiteLink(cave);
        const safeReporterName = escapeStatsHtml(cave.reporterName || 'Unknown');
        const safeReporterNSS = escapeStatsHtml(cave.reporterNSS || cave.reporter || 'Unknown');
        const safeDate = escapeStatsHtml(cave.date || 'Unknown');
        const safeNotes = cave.notes ? escapeStatsHtml(cave.notes) : '';
        // cave.id is server-generated, but not from a trusted alphabet -
        // for a new_cave approval it's built from the submitter's county
        // value (see generateNextCaveId in server.js), so it must be
        // treated as untrusted here the same as every member-supplied
        // field above. safeId covers the HTML text below; jsId is for the
        // data-click (button action) attributes further down, which need a
        // correctly quoted-and-escaped JS string literal, not just HTML-
        // escaped text - same pattern as jsUsername in the Account
        // Management table.
        const safeId = escapeStatsHtml(cave.id);
        const jsId = escapeStatsHtml(JSON.stringify(cave.id));

        marker.bindPopup(`
          <div class="cave-popup">
            <h3>${safeId} – ${safeName}</h3>

            <div class="cave-popup-content">
              <!-- Basic Information -->
              <div style="margin-bottom: 10px;">
                <p><strong>Type:</strong> ${safeType}</p>
                <p><strong>State:</strong> ${(() => {
                  const resolved = resolveCaveStateAndCounty(cave);
                  return resolved.state ? escapeStatsHtml(getStateName(resolved.state)) : 'Unknown';
                })()}</p>
                <p><strong>County:</strong> ${(() => {
                  const resolved = resolveCaveStateAndCounty(cave);
                  return resolved.county ? escapeStatsHtml(`${resolved.county} - ${getCountyName(resolved.state, resolved.county)}`) : 'Unknown';
                })()}</p>
                <p><strong>Coordinates:</strong> ${escapeStatsHtml(Number(cave.lat).toFixed(6))}, ${escapeStatsHtml(Number(cave.lng).toFixed(6))}</p>
                <p><strong>Location Accuracy:</strong> ${(() => {
                  if (!cave.locationAccuracy) return 'Unknown';
                  const accuracyMap = {
                    'D': 'D - 5 feet (lidar)',
                    'E': 'E - 10 feet',
                    'F': 'F - 20 feet',
                    'G': 'G - 30 feet',
                    'H': 'H - 55 feet',
                    'I': 'I - 100 feet',
                    'J': 'J - 200 feet',
                    'K': 'K - 300 feet',
                    'L': 'L - 550 feet',
                    'M': 'M - 1000 feet',
                    'N': 'N - Mapped',
                    'U': 'U - Unknown'
                  };
                  return accuracyMap[cave.locationAccuracy] || escapeStatsHtml(cave.locationAccuracy);
                })()}</p>
              </div>

              <!-- Access & Entry -->
              <div style="margin-bottom: 10px;">
                <p><strong>Entry Status:</strong> ${safeEntryStatus} - ${entryStatusText}</p>
                <p><strong>Owner/Entity:</strong> ${safeOwnerInfo}</p>
                ${websiteLink ? `<p><strong>Website:</strong> ${websiteLink}</p>` : ''}
              </div>

              <!-- Physical Details -->
              <div style="margin-bottom: 10px;">
                <p><strong>Entrance Type:</strong> ${cave.entranceType ? escapeStatsHtml(`${cave.entranceType} - ${getEntranceTypeName(cave.entranceType)}`) : 'N/A'}</p>
                <p><strong>Field Indication:</strong> ${cave.fieldIndication ? escapeStatsHtml(`${cave.fieldIndication} - ${getFieldIndicationName(cave.fieldIndication)}`) : 'N/A'}</p>
                <p><strong>Elevation:</strong> ${escapeStatsHtml(cave.elevation || 'Unknown')} ft</p>
              </div>

              <!-- Dimensions -->
              <div style="margin-bottom: 10px;">
                ${cave.overallLength ? `<p><strong>Overall Length:</strong> ${escapeStatsHtml(cave.overallLength)} ft</p>` : ''}
                <p><strong>Horizontal Length:</strong> ${escapeStatsHtml(cave.length || 'Unknown')} ft</p>
                <p><strong>Vertical Extent:</strong> ${escapeStatsHtml(cave.vertical || 'Unknown')} ft</p>
                <p><strong>Water Depth:</strong> ${escapeStatsHtml(cave.waterDepth || cave.water || 'Unknown')} ft</p>
                <p><strong>Deepest Pitch:</strong> ${escapeStatsHtml(cave.pitch || 'Unknown')} ft</p>
              </div>

              <!-- Technical Details -->
              <div style="margin-bottom: 10px;">
                <p><strong>Geology:</strong> ${cave.geology ? escapeStatsHtml(`${cave.geology} - ${getGeologyName(cave.geology)}`) : 'Unknown'}</p>
                <p><strong>Map Type:</strong> ${(() => {
                  if (!cave.mapType) return 'Unknown';
                  const mapTypeMap = {
                    'K': 'K - Knotted Line and Compass',
                    'M': 'M - Mixed Methods',
                    'P': 'P - Pace and Compass',
                    'S': 'S - Sketch',
                    'T': 'T - Tape, Compass, Inclinometer',
                    'U': 'U - Unmapped'
                  };
                  return mapTypeMap[cave.mapType] || escapeStatsHtml(cave.mapType);
                })()}</p>
                <p><strong>Map Status:</strong> ${(() => {
                  if (!cave.mapStatus) return 'Unknown';
                  const mapStatusMap = {
                    'I': 'I - Improved Map',
                    'N': 'N - New Map / Survey',
                    'P': 'P - In Progress',
                    'R': 'R - Redraw of Old Map'
                  };
                  return mapStatusMap[cave.mapStatus] || escapeStatsHtml(cave.mapStatus);
                })()}</p>
              </div>

              <!-- Equipment & Exploration -->
              <div style="margin-bottom: 10px;">
                <p><strong>Equipment Needed:</strong> ${equipmentText}</p>
                <p><strong>Exploration Possibilities:</strong> ${explorationText}</p>
              </div>

              <!-- Safety Information -->
              <div style="margin-bottom: 10px;">
                <p><strong>Hazardous Conditions:</strong> <span class="${hazardous ? 'hazard-text' : ''}" style="color: ${hazardsText === 'None reported' ? 'green' : 'red'};">${hazardsText}</span></p>
              </div>

              <!-- Reporter Information -->
              <div style="margin-bottom: 10px;">
                <p><strong>Reporter:</strong> ${safeReporterName}</p>
                <p><strong>Reporter NSS #:</strong> ${safeReporterNSS}</p>
                <p><strong>Date:</strong> ${safeDate}</p>
              </div>

              <!-- Notes -->
              ${safeNotes ? `<div style="margin-bottom: 10px;"><p><strong>Notes:</strong> ${safeNotes}</p></div>` : ''}
            </div>

            <div class="popup-actions">
              <button class="btn-success cp-entry" data-click="openCaveProfile(${jsId})">Full Profile</button>
              <button class="btn-view-map" data-click="viewCaveNarrative(${jsId})">View Narrative</button>
              <button class="edit-cave-btn" data-click="editCaveFromMap(${jsId}, { fromMap: true })">Edit Cave</button>
              <button data-click="initiateMove(${jsId})">Click to Move</button>
              <button data-click="closePopup()">Close</button>
            </div>
          </div>
        `, hazardous ? { className: 'hazard-popup' } : undefined);

        // Add always-visible tooltip label
        marker.bindTooltip(`${safeId} – ${safeName}`, {
          permanent: true,
          direction: 'right',
          offset: [10, 0],
          className: 'cave-label-tooltip'
        });
        
        // Add marker to the caves layer
        marker.caveId = cave.id; // (found by focusOnCave)
        cavesLayer.addLayer(marker);
      };
      filteredCaves.forEach((cave) => {
        try { addCaveMarker(cave); } catch (err) { console.error(`Couldn't put cave ${cave && cave.id} on the map:`, err); }
      });
      
      // If no caves match the filter, show a message - but only when there
      // was actual cave data to filter in the first place. This also runs
      // automatically before caveDataStore has finished loading (right
      // after login, now that the map is the default landing tab - see
      // initializeMap()'s own call, handleMapTabClick()'s "make sure caves
      // are loaded" check, and updateCaveDataStore() below, all of which
      // can fire while caveDataStore is still empty), and that's not a
      // real "your filters matched nothing" case worth a blocking alert()
      // - it's just not loaded yet, and will correct itself automatically
      // once it is.
      //
      // That same "not loaded yet" case must take its own branch here too,
      // not just skip the alert: L.latLngBounds([]).fitBounds() throws
      // "Bounds are not valid" for an empty array, so falling through to
      // the bounds-fitting branch below with zero caves turned the old
      // alert-spam bug into an uncaught exception instead - still thrown
      // (and still aborting the rest of this function) every time the map
      // tab loads before cave data has arrived, just silently instead of
      // visibly.
      if (filteredCaves.length === 0) {
        if (caveDataStore.length > 0) {
          alert("No caves match the current filters. Try adjusting your filters.");
        }
      } else if (filteredCaves.length === 1) {
        // If only one cave is shown, zoom to it
        map.setView([filteredCaves[0].lat, filteredCaves[0].lng], 15);
      } else {
        // Create a bounds object to fit all markers
        const bounds = L.latLngBounds(filteredCaves.map(cave => [cave.lat, cave.lng]));
        // Each waypoint's label hangs off to its right, so the waypoints sit
        // left of and above the middle, but clear of the zoom buttons. (The
        // same 100px of room each way as before, so the zoom doesn't change.)
        // No animation: one in progress would undo it.
        map.fitBounds(bounds, { paddingTopLeft: [65, 35], paddingBottomRight: [35, 65], animate: false });
        // then the spare room on the left goes to the right: the westernmost
        // waypoint ends up just right of the zoom buttons, at the same zoom
        try {
          const nw = map.latLngToContainerPoint(bounds.getNorthWest());
          const dx = Math.max(0, Math.round(nw.x - 65)); // (clear of the zoom buttons)
          // (up only a little: on a tall map the waypoints would bunch at the top)
          const dy = Math.min(20, Math.max(0, Math.round(nw.y - 15)));
          if (dx || dy) map.panBy([dx, dy], { animate: false });
        } catch (e) { /* the map isn't laid out yet */ }
      }
      
      // Style tooltips after adding markers
      setTimeout(styleTooltips, 100);

      console.log(`Filtered caves to ${filteredCaves.length} matching the criteria`);
    }

    function addTooltipStyles() {
      // Create a style element
      const styleEl = document.createElement('style');
      styleEl.innerHTML = `
        .leaflet-tooltip.cave-label-tooltip {
          background-color: rgba(255, 255, 255, 0.7) !important;
          font-size: 10px !important;
        }
      `;
      document.head.appendChild(styleEl);
    }
    
    // Focus on a specific cave on the map
    function focusOnCave(caveId, lat, lng) {
      // The map is made when its tab first opens; make sure it exists
      if (!map && typeof initializeMap === 'function') { try { initializeMap(); } catch (err) { console.error(err); } }
      if (!map) return;

      // Zoom to the cave first, with its marker in the middle of the map
      // (the map was hidden until now, so it measures itself first), so
      // nothing below can stop that from happening
      map.invalidateSize();
      map.setView([lat, lng], 16, { animate: false });

      // Show every cave again: no filter may hide this one
      activeSubmissionId = null;
      ['map-filter-county', 'map-filter-type', 'map-filter-status', 'map-filter-map-status'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = 'all';
      });
      try { loadCavesToMap(); } catch (err) { console.error('Reloading the map markers failed:', err); }

      // Open this cave's card without moving the map to fit it, so the cave
      // stays centred even if the card runs off the edge. If its marker
      // isn't there, a card with its name opens at the spot instead.
      const openCard = () => {
        let found = false;
        if (cavesLayer) cavesLayer.eachLayer(function(layer) {
          if (layer.caveId !== caveId || !layer.getPopup()) return;
          found = true;
          if (layer.isPopupOpen && layer.isPopupOpen()) return;
          const popup = layer.getPopup();
          const autoPan = popup.options.autoPan;
          popup.options.autoPan = false;
          layer.openPopup();
          popup.options.autoPan = autoPan;
        });
        if (!found) {
          const cave = caveDataStore.find((c) => c.id === caveId) || {};
          L.popup({ autoPan: false }).setLatLng([lat, lng])
            .setContent(`<strong>${escapeStatsHtml(cave.name || caveId)}</strong><br>${escapeStatsHtml(caveId)}`).openOn(map);
        }
      };
      openCard();
      // and again once the map tab has finished showing (its own setup runs
      // a moment after the tab opens), with the map scrolled into view -
      // it's below the map tools on the page
      setTimeout(() => {
        map.invalidateSize();
        map.setView([lat, lng], Math.max(map.getZoom(), 16), { animate: false });
        openCard();
        map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 350);
    }
    
    // Show all caves from a specific submission on the map
    function showSubmissionOnMap(submissionId) {
      // Set active submission ID
      activeSubmissionId = submissionId;
      
      // Reset other filters
      document.getElementById('map-filter-county').value = 'all';
      document.getElementById('map-filter-type').value = 'all';
      document.getElementById('map-filter-status').value = 'all';
      document.getElementById('map-filter-map-status').value = 'all';
      
      // Apply filters to show only caves from this submission
      applyMapFilters();
    }
    
    // Reset map filters and show all caves
    function resetMapFilters() {
      // Reset active submission ID
      activeSubmissionId = null;
      
      // Reset filters
      document.getElementById('map-filter-county').value = 'all';
      document.getElementById('map-filter-type').value = 'all';
      document.getElementById('map-filter-status').value = 'all';
      document.getElementById('map-filter-map-status').value = 'all';
      
      // Clear and reload map markers
      loadCavesToMap();
    }
    
    // Close the current popup
    function closePopup() {
      map.closePopup();
    }

    // Function to open the narrative tab for a specific cave
    function viewCaveNarrative(caveId) {
      console.log(`Opening narrative for cave ${caveId}`);
      
      // Close the popup first
      map.closePopup();
      
      // Switch to the narrative tab
      document.querySelector('[data-tab="narrative-tab"]').click();
      
      // Wait a short time for the tab to load
      setTimeout(() => {
        // Set the dropdown value to select this cave
        const narrativeSelect = document.getElementById('narrative-cave-select');
        if (narrativeSelect) {
          narrativeSelect.value = caveId;
          
          // Trigger the change event to load the narrative editor
          const changeEvent = new Event('change');
          narrativeSelect.dispatchEvent(changeEvent);
          
          // Also trigger the loadNarrativeEditor function directly
          loadNarrativeEditor();
        } else {
          console.error("Narrative cave select dropdown not found");
        }
      }, 200);
    }
    
// Create the Dimensions Stats Card
function createDimensionsStatsCard() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');

  // Create the card
  const card = document.createElement('div');
  card.className = 'stats-card';
  card.dataset.cardId = 'dimensions';
  
  // Add header
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Dimension Statistics</h4>
    </div>
    <div class="stats-card-body">
      <div class="stat-item">
        <span class="stat-label">Average Cave Length:</span>
        <span class="stat-value" id="avg-cave-length">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Longest Cave:</span>
        <span class="stat-value" id="longest-cave">None</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Average Vertical Extent:</span>
        <span class="stat-value" id="avg-vertical">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Deepest Cave:</span>
        <span class="stat-value" id="deepest-cave">None</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Maximum Water Depth:</span>
        <span class="stat-value" id="max-water-depth">0</span>
      </div>
    </div>
  `;
  
  // Add the card to the grid
  statsGrid.appendChild(card);
}

// Create the Historical Data Chart
function createHistoricalDataChart() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');

  // Create the card for a full-width chart
  const card = document.createElement('div');
  card.className = 'stats-card full-width';
  card.dataset.cardId = 'historical-timeline';
  
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Cave Discovery Timeline</h4>
    </div>
    <div class="stats-card-body">
      <div id="discovery-timeline-chart" class="chart-container" style="height: 300px;"></div>
    </div>
  `;
  
  // Add the card to the grid
  statsGrid.appendChild(card);
  
  // Create the chart
  setTimeout(() => {
    // Process data to create a timeline
    // This uses the 'date' field (YYMM format) from your cave data
    const caves = caveDataStore.filter(cave => cave.date);
    
    // Group by year
    const yearCounts = {};
    caves.forEach(cave => {
      let year = '';
      if (cave.date && cave.date.length >= 2) {
        // Convert YY to full year (assuming 20YY for recent years)
        const yearPrefix = parseInt(cave.date.substring(0, 2)) < 50 ? '20' : '19';
        year = yearPrefix + cave.date.substring(0, 2);
      } else {
        return; // Skip caves without proper date
      }
      
      if (!yearCounts[year]) {
        yearCounts[year] = 1;
      } else {
        yearCounts[year]++;
      }
    });
    
    // Convert to arrays for Chart.js
    const years = Object.keys(yearCounts).sort();
    const counts = years.map(year => yearCounts[year]);
    
    // Calculate cumulative counts
    const cumulativeCounts = [];
    let runningTotal = 0;
    counts.forEach(count => {
      runningTotal += count;
      cumulativeCounts.push(runningTotal);
    });
    
    // Create the chart
    const ctx = document.createElement('canvas');
    ctx.id = 'timeline-canvas';
    ctx.height = 300;
    document.getElementById('discovery-timeline-chart').innerHTML = '';
    document.getElementById('discovery-timeline-chart').appendChild(ctx);
    
    new Chart(ctx, {
      type: 'line',
      data: {
        labels: years,
        datasets: [
          {
            label: 'Caves Discovered per Year',
            data: counts,
            backgroundColor: '#4b86b4',
            borderColor: '#4b86b4',
            borderWidth: 2,
            pointRadius: 3,
            yAxisID: 'y-axis-1'
          },
          {
            label: 'Cumulative Total',
            data: cumulativeCounts,
            backgroundColor: '#2a4d69',
            borderColor: '#2a4d69',
            borderWidth: 2,
            pointRadius: 2,
            yAxisID: 'y-axis-2'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: {
            position: 'left',
            id: 'y-axis-1',
            beginAtZero: true,
            title: {
              display: true,
              text: 'Caves per Year'
            }
          },
          y1: {
            position: 'right',
            id: 'y-axis-2',
            beginAtZero: true,
            title: {
              display: true,
              text: 'Cumulative Total'
            },
            grid: {
              drawOnChartArea: false
            }
          }
        }
      }
    });
  }, 100);
}

// Create the Geology Card
function createGeologyCard() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');

  // Create the card
  const card = document.createElement('div');
  card.className = 'stats-card chart-card';
  card.dataset.cardId = 'geology';
  
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Geological Distribution</h4>
    </div>
    <div class="stats-card-body">
      <div id="geology-chart" class="chart-container"></div>
    </div>
  `;
  
  // Add the card to the grid
  statsGrid.appendChild(card);
  
  // Create the chart
  setTimeout(() => {
    // Count caves by geological formation
    const geologyCounts = {};
    const geologyCodes = {
      'HA': 'Hawthorne',
      'CH': 'Chattahoochee',
      'SU': 'Suwannee',
      'MA': 'Marianna',
      'CR': 'Crystal River',
      'OC': 'Ocala Limestone',
      '': 'Unknown'
    };
    
    caveDataStore.forEach(cave => {
      const geology = cave.geology || '';
      const formationName = geologyCodes[geology] || geology || 'Unknown';
      
      if (!geologyCounts[formationName]) {
        geologyCounts[formationName] = 1;
      } else {
        geologyCounts[formationName]++;
      }
    });
    
    // Convert to arrays for Chart.js
    const formations = Object.keys(geologyCounts);
    const counts = formations.map(formation => geologyCounts[formation]);
    
    // Create chart
    const ctx = document.createElement('canvas');
    ctx.id = 'geology-canvas';
    ctx.height = 220;
    document.getElementById('geology-chart').innerHTML = '';
    document.getElementById('geology-chart').appendChild(ctx);
    
    new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: formations,
        datasets: [{
          data: counts,
          backgroundColor: [
            '#1a9641',
            '#2c7fb8',
            '#4b86b4',
            '#f46d43',
            '#7b3294',
            '#d53e4f',
            '#adcbe3'
          ],
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'bottom'
          }
        }
      }
    });
  }, 100);
}

// Whether a cave has a hazardous condition: any of the hazard boxes ticked on Edit Cave Data, or
// (older records) a hazard named in its hazard text - the same rule as the Hazard Statistics card.
function caveHasHazard(cave) {
  if (!cave) return false;
  const h = cave.hazards;
  if (h) return !!(h.badAir || h.unstable || h.casualties || h.histoplasmosis);
  if (!cave.hazardousConditions) return false;
  const t = String(cave.hazardousConditions).toLowerCase();
  return /air|oxygen|unstable|collapse|casualt|death|histo/.test(t);
}

// Create Hazard Stats Card
function createHazardStatsCard() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');

  // Create the card
  const card = document.createElement('div');
  card.className = 'stats-card';
  card.dataset.cardId = 'hazards';
  
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Hazard Statistics</h4>
    </div>
    <div class="stats-card-body">
      <div class="stat-item">
        <span class="stat-label">Caves with Bad Air:</span>
        <span class="stat-value" id="bad-air-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Unstable/Collapse Risk:</span>
        <span class="stat-value" id="unstable-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Caves with Known Casualties:</span>
        <span class="stat-value" id="casualties-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Histoplasmosis Risk:</span>
        <span class="stat-value" id="histoplasmosis-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Total Caves with Hazards:</span>
        <span class="stat-value" id="total-hazards-count">0</span>
      </div>
    </div>
  `;
  
  // Add the card to the grid
  statsGrid.appendChild(card);
}

// Function to update hazard statistics
function updateHazardStats() {
  let badAirCount = 0;
  let unstableCount = 0;
  let casualtiesCount = 0;
  let histoplasmosisCount = 0;
  let totalHazardCount = 0;
  
  // Count caves with each type of hazard
  caveDataStore.forEach(cave => {
    let hasHazard = false;
    
    if (cave.hazards) {
      if (cave.hazards.badAir) {
        badAirCount++;
        hasHazard = true;
      }
      if (cave.hazards.unstable) {
        unstableCount++;
        hasHazard = true;
      }
      if (cave.hazards.casualties) {
        casualtiesCount++;
        hasHazard = true;
      }
      if (cave.hazards.histoplasmosis) {
        histoplasmosisCount++;
        hasHazard = true;
      }
    } else if (cave.hazardousConditions) {
      const hazardText = String(cave.hazardousConditions).toLowerCase();
      
      if (hazardText.includes('air') || hazardText.includes('oxygen')) {
        badAirCount++;
        hasHazard = true;
      }
      if (hazardText.includes('unstable') || hazardText.includes('collapse')) {
        unstableCount++;
        hasHazard = true;
      }
      if (hazardText.includes('casualt') || hazardText.includes('death')) {
        casualtiesCount++;
        hasHazard = true;
      }
      if (hazardText.includes('histo')) {
        histoplasmosisCount++;
        hasHazard = true;
      }
    }
    
    if (hasHazard) {
      totalHazardCount++;
    }
  });
  
  // Update UI
  document.getElementById('bad-air-count').textContent = badAirCount;
  document.getElementById('unstable-count').textContent = unstableCount;
  document.getElementById('casualties-count').textContent = casualtiesCount;
  const histoEl = document.getElementById('histoplasmosis-count');
  if (histoEl) histoEl.textContent = histoplasmosisCount;
  document.getElementById('total-hazards-count').textContent = totalHazardCount;
}

// Create Elevation Distribution Chart
function createElevationDistributionChart() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');

  // Create the card
  const card = document.createElement('div');
  card.className = 'stats-card chart-card';
  card.dataset.cardId = 'elevation';
  
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Elevation Distribution</h4>
    </div>
    <div class="stats-card-body">
      <div id="elevation-chart" class="chart-container"></div>
    </div>
  `;
  
  // Add the card to the grid
  statsGrid.appendChild(card);
  
  // Create the chart
  setTimeout(() => {
    // Get caves with valid elevation data
    const cavesWithElevation = caveDataStore.filter(cave => 
      cave.elevation && !isNaN(parseFloat(cave.elevation)));
    
    // Create elevation ranges (buckets)
    const elevationRanges = [
      '0-50 ft', '51-100 ft', '101-150 ft', '151-200 ft', 
      '201-250 ft', '251-300 ft', '301+ ft'
    ];
    
    const rangeCounts = [0, 0, 0, 0, 0, 0, 0];
    
    // Count caves in each elevation range
    cavesWithElevation.forEach(cave => {
      const elevation = parseFloat(cave.elevation);
      
      if (elevation <= 50) rangeCounts[0]++;
      else if (elevation <= 100) rangeCounts[1]++;
      else if (elevation <= 150) rangeCounts[2]++;
      else if (elevation <= 200) rangeCounts[3]++;
      else if (elevation <= 250) rangeCounts[4]++;
      else if (elevation <= 300) rangeCounts[5]++;
      else rangeCounts[6]++;
    });
    
    // Create chart
    const ctx = document.createElement('canvas');
    ctx.id = 'elevation-canvas';
    ctx.height = 220;
    document.getElementById('elevation-chart').innerHTML = '';
    document.getElementById('elevation-chart').appendChild(ctx);
    
    new Chart(ctx, {
      type: 'bar',
      data: {
        labels: elevationRanges,
        datasets: [{
          label: 'Number of Caves',
          data: rangeCounts,
          backgroundColor: '#4b86b4',
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: {
            beginAtZero: true,
            ticks: {
              stepSize: 1
            }
          }
        },
        plugins: {
          legend: {
            display: false
          }
        }
      }
    });
  }, 100);
}

// A cave's website as a link (only http/https addresses; shown by its host name)
function caveWebsiteLink(cave) {
  const raw = cave && typeof cave.website === 'string' ? cave.website.trim() : '';
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch (e) { return ''; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  return `<a href="${escapeStatsHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeStatsHtml(url.hostname.replace(/^www\./, ''))}</a>`;
}

// Minimal HTML-escaping for the stat cards below that interpolate member
// names into innerHTML (narrative authors, submitters).
function escapeStatsHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ----- Documentation Coverage -----
// What fraction of the database actually has a written narrative/trip
// report. Backed by /get-caves-with-narratives, the same real,
// server-side narrative system the Narrative tab itself uses.
function createDocumentationCoverageCard() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');
  const card = document.createElement('div');
  card.className = 'stats-card';
  card.dataset.cardId = 'documentation-coverage';
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Documentation Coverage</h4>
    </div>
    <div class="stats-card-body">
      <div class="stat-item">
        <span class="stat-label">Caves with a Narrative:</span>
        <span class="stat-value" id="documented-caves-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Caves without a Narrative:</span>
        <span class="stat-value" id="undocumented-caves-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Coverage:</span>
        <span class="stat-value" id="documentation-coverage-pct">0%</span>
      </div>
    </div>
  `;
  statsGrid.appendChild(card);
}

async function updateDocumentationCoverage() {
  const countEl = document.getElementById('documented-caves-count');
  if (!countEl) return;
  try {
    const response = await fetch('/get-caves-with-narratives');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const caveIds = await response.json();
    const documentedSet = new Set(caveIds);

    const total = caveDataStore.length;
    const documented = caveDataStore.filter(cave => documentedSet.has(cave.id)).length;
    const undocumented = total - documented;
    const pct = total ? Math.round((documented / total) * 100) : 0;

    countEl.textContent = documented;
    document.getElementById('undocumented-caves-count').textContent = undocumented;
    document.getElementById('documentation-coverage-pct').textContent = `${pct}%`;
  } catch (error) {
    console.error('Failed to load documentation coverage:', error);
  }
}

// ----- Top Contributors -----
// Leaderboard by narratives written (/get-all-narratives-log) and submissions
// made (/api/pending-submissions).
function createTopContributorsCard() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');
  const card = document.createElement('div');
  card.className = 'stats-card full-width';
  card.dataset.cardId = 'top-contributors';
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Top Contributors</h4>
    </div>
    <div class="stats-card-body">
      <table class="stats-table" id="top-contributors-table">
        <thead>
          <tr><th>Member</th><th>Narratives</th><th>Submissions</th><th>Total</th></tr>
        </thead>
        <tbody><tr><td colspan="4">Loading...</td></tr></tbody>
      </table>
    </div>
  `;
  statsGrid.appendChild(card);
}

async function updateTopContributors() {
  const tbody = document.querySelector('#top-contributors-table tbody');
  if (!tbody) return;

  const counts = {};
  const bump = (name, field) => {
    if (!name) return;
    if (!counts[name]) counts[name] = { narratives: 0, submissions: 0 };
    counts[name][field]++;
  };

  try {
    const response = await fetch('/get-all-narratives-log');
    if (response.ok) {
      const narratives = await response.json();
      narratives.forEach(n => {
        if (!n.isDeleted) bump(n.user, 'narratives');
      });
    }
  } catch (error) {
    console.error('Failed to load narrative activity for contributors:', error);
  }

  try {
    const subResponse = await fetch('/api/pending-submissions');
    if (subResponse.ok) {
      const submissions = await subResponse.json();
      submissions.forEach(sub => bump(sub.submittedBy, 'submissions'));
    }
  } catch (error) {
    console.error('Failed to load submissions for contributors:', error);
  }

  const rows = Object.entries(counts)
    .map(([name, c]) => ({ name, ...c, total: c.narratives + c.submissions }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 8);

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4">No contributor activity yet.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(r => `
    <tr>
      <td>${escapeStatsHtml(r.name)}</td>
      <td>${r.narratives}</td>
      <td>${r.submissions}</td>
      <td>${r.total}</td>
    </tr>
  `).join('');
}

// ----- Map / Survey Status Coverage -----
// mapType and mapStatus exist on every cave record but nothing charts them
// today. Codes match the <select> options in the Edit Cave form.
function createMapStatusChart() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');
  const card = document.createElement('div');
  card.className = 'stats-card chart-card';
  card.dataset.cardId = 'map-status';
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Map / Survey Status</h4>
    </div>
    <div class="stats-card-body">
      <div id="map-status-chart" class="chart-container"></div>
      <div class="stat-item" style="margin-top: 10px;">
        <span class="stat-label">Unmapped Caves:</span>
        <span class="stat-value" id="unmapped-caves-count">0</span>
      </div>
    </div>
  `;
  statsGrid.appendChild(card);

  setTimeout(() => {
    const mapTypeLabels = {
      'K': 'Knotted Line & Compass',
      'M': 'Mixed Methods',
      'P': 'Pace & Compass',
      'S': 'Sketch',
      'T': 'Tape/Compass/Inclinometer',
      'U': 'Unmapped',
      '': 'Unknown'
    };

    const counts = {};
    let unmapped = 0;
    caveDataStore.forEach(cave => {
      const code = cave.mapType || '';
      const label = mapTypeLabels[code] || code || 'Unknown';
      counts[label] = (counts[label] || 0) + 1;
      if (code === 'U') unmapped++;
    });

    const labels = Object.keys(counts);
    const data = labels.map(label => counts[label]);

    const ctx = document.createElement('canvas');
    ctx.id = 'map-status-canvas';
    ctx.height = 220;
    document.getElementById('map-status-chart').innerHTML = '';
    document.getElementById('map-status-chart').appendChild(ctx);

    new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{
          data,
          backgroundColor: ['#2a4d69', '#4b86b4', '#adcbe3', '#e4572e', '#f3a712', '#a8a8a8', '#7b3294'],
          borderWidth: 1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom' }
        }
      }
    });

    document.getElementById('unmapped-caves-count').textContent = unmapped;
  }, 100);
}

// ----- Submission Review Funnel -----
// Pending/approved/rejected counts and average time to approval, from the
// real submission queue (/api/pending-submissions).
function createSubmissionFunnelCard() {
  // getElementById, not a '.stats-grid' class selector - the Website
  // Management tab's Usage Snapshot grid (#usage-snapshot-grid) also has
  // that class and appears earlier in the DOM, so querySelector('.stats-grid')
  // silently matched that one instead of the Statistics tab's own grid,
  // leaving these cards created but invisible (and invisible to the
  // Customize Layout panel, which only looks inside #stats-grid).
  const statsGrid = document.getElementById('stats-grid');
  const card = document.createElement('div');
  card.className = 'stats-card';
  card.dataset.cardId = 'submission-funnel';
  card.innerHTML = `
    <div class="stats-card-header">
      <h4>Submission Review Funnel</h4>
    </div>
    <div class="stats-card-body">
      <div class="stat-item">
        <span class="stat-label">Pending Review:</span>
        <span class="stat-value" id="funnel-pending-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Approved:</span>
        <span class="stat-value" id="funnel-approved-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Rejected:</span>
        <span class="stat-value" id="funnel-rejected-count">0</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">Avg. Time to Approval:</span>
        <span class="stat-value" id="funnel-avg-turnaround">N/A</span>
      </div>
    </div>
  `;
  statsGrid.appendChild(card);
}

async function updateSubmissionFunnel() {
  const pendingEl = document.getElementById('funnel-pending-count');
  if (!pendingEl) return;

  let pending = 0, approved = 0, rejected = 0;
  const turnaroundDays = [];

  try {
    const response = await fetch('/api/pending-submissions');
    if (response.ok) {
      const submissions = await response.json();
      submissions.forEach(sub => {
        if (sub.status === 'approved') {
          approved++;
          if (sub.submittedAt && sub.approvedDate) {
            const days = (new Date(sub.approvedDate) - new Date(sub.submittedAt)) / (1000 * 60 * 60 * 24);
            if (!isNaN(days) && days >= 0) turnaroundDays.push(days);
          }
        } else if (sub.status === 'rejected') {
          rejected++;
        } else {
          pending++;
        }
      });
    }
  } catch (error) {
    console.error('Failed to load submissions for the review funnel:', error);
  }

  pendingEl.textContent = pending;
  document.getElementById('funnel-approved-count').textContent = approved;
  document.getElementById('funnel-rejected-count').textContent = rejected;

  document.getElementById('funnel-avg-turnaround').textContent = turnaroundDays.length
    ? (turnaroundDays.reduce((a, b) => a + b, 0) / turnaroundDays.length).toFixed(1) + ' days'
    : 'N/A';
}

// A number of Florida's older multi-entrance caves predate the `entrances`
// array convention and are instead stored as separate sibling records with
// a single trailing lowercase letter on the ID (FJK0227a, FJK0227b, ...) -
// one database row per physical entrance, rather than one row for the cave
// with its extra entrances nested inside. caveDataStore.length therefore
// overcounts distinct caves by however many of these legacy sibling groups
// exist. This strips that trailing letter to recover the shared "real"
// cave identity, so siblings can be grouped back into one cave - a cave ID
// otherwise never ends directly in a lowercase letter. Mirrors
// caveBaseId()/countDistinctCaves()/countTotalEntrances() in server.js.
function caveBaseId(id) {
  const m = /^(.+\d)[a-z]$/.exec(id || '');
  return m ? m[1] : id;
}
function countDistinctCaves(caves) {
  return new Set(caves.map(c => caveBaseId(c.id) || c.id)).size;
}
function countTotalEntrances(caves) {
  return caves.reduce((sum, c) => sum + 1 + (Array.isArray(c.entrances) ? c.entrances.length : 0), 0);
}
// One representative record per distinct cave (first one found), for stats
// that break caves down by a property (type, etc.) rather than just
// counting them - a lettered-suffix sibling carries its own copy of that
// property, so counting straight from caveDataStore double-counts those
// too, not just the overall total.
function dedupeCavesByBaseId(caves) {
  const seen = new Set();
  const out = [];
  for (const c of caves) {
    const key = caveBaseId(c.id) || c.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

// Update the statistics page with real data
function updateStatistics() {
  applyChartTheme();
  // Several cards below call `new Chart(...)` directly - if this runs
  // before the Chart.js <script> tag (added at DOMContentLoaded) has
  // actually finished loading over the network, that throws a
  // ReferenceError partway through and every stat after the first chart
  // silently never updates. Retry briefly instead of assuming it's ready.
  if (typeof Chart === 'undefined') {
    setTimeout(updateStatistics, 150);
    return;
  }

  console.log("Updating statistics with cave data...");

  // Basic counts. "Total Caves" is distinct caves - it collapses the
  // legacy lettered-suffix sibling records some older multi-entrance caves
  // are still stored as (see countDistinctCaves above) so it isn't
  // inflated by counting each of a cave's entrances as its own cave.
  // "Total Entrances" is the uncollapsed figure, every entrance however
  // it's represented, for anyone who wants that instead.
  const distinctCaves = dedupeCavesByBaseId(caveDataStore);
  const totalCaves = distinctCaves.length;
  document.getElementById('total-caves').textContent = totalCaves;
  document.getElementById('total-entrances').textContent = countTotalEntrances(caveDataStore);

  // Count by type
  const landCaves = distinctCaves.filter(cave => String(cave.type || '').includes('Land')).length;
  const underwaterCaves = distinctCaves.filter(cave => String(cave.type || '').includes('Underwater')).length;
  document.getElementById('land-caves').textContent = landCaves;
  document.getElementById('underwater-caves').textContent = underwaterCaves;

  // Count unique state+county pairs - a bare county code can collide across
  // states, so pairing it with state avoids undercounting.
  const counties = new Set(caveDataStore.map(cave => {
    const resolved = resolveCaveStateAndCounty(cave);
    return `${resolved.state || ''}|${resolved.county || ''}`;
  }));
  document.getElementById('counties-count').textContent = counties.size;
  
  // Count by entry status
  const commercialCaves = caveDataStore.filter(cave => cave.entryStatus === 'C').length;
  const governmentCaves = caveDataStore.filter(cave => ['G', 'K'].includes(cave.entryStatus)).length;
  const privateCaves = caveDataStore.filter(cave => ['P', 'F', 'R'].includes(cave.entryStatus)).length;
  const otherAccessCaves = totalCaves - commercialCaves - governmentCaves - privateCaves;
  
  document.getElementById('commercial-caves').textContent = commercialCaves;
  document.getElementById('government-caves').textContent = governmentCaves;
  document.getElementById('private-caves').textContent = privateCaves;
  document.getElementById('other-access-caves').textContent = otherAccessCaves;
  
  // Create charts
  createCaveTypesChart(landCaves, underwaterCaves);
  createCountiesChart(caveDataStore);
  createEntryStatusChart(commercialCaves, governmentCaves, privateCaves, otherAccessCaves);
  createEquipmentChart(caveDataStore);

// Make sure each card exists before updating
if (!document.getElementById('avg-cave-length')) {
    createDimensionsStatsCard();
  }
  
  if (!document.getElementById('geology-chart')) {
    createGeologyCard();
  }
  
  if (!document.getElementById('bad-air-count')) {
    createHazardStatsCard();
  }
  
  if (!document.getElementById('elevation-chart')) {
    createElevationDistributionChart();
  }
  
  if (!document.getElementById('discovery-timeline-chart')) {
    createHistoricalDataChart();
  }

  if (!document.getElementById('documented-caves-count')) {
    createDocumentationCoverageCard();
  }
  updateDocumentationCoverage();

  if (!document.getElementById('top-contributors-table')) {
    createTopContributorsCard();
  }
  updateTopContributors();

  if (!document.getElementById('map-status-chart')) {
    createMapStatusChart();
  }

  if (!document.getElementById('funnel-pending-count')) {
    createSubmissionFunnelCard();
  }
  updateSubmissionFunnel();

  // Call hazard stats update
  updateHazardStats();
  
  // Calculate dimension statistics
  const cavesWithLength = caveDataStore.filter(cave => 
    cave.length && !isNaN(parseFloat(cave.length)));
  const totalLength = cavesWithLength.reduce((sum, cave) => 
    sum + parseFloat(cave.length), 0);
  const avgLength = cavesWithLength.length ? 
    Math.round(totalLength / cavesWithLength.length) : 0;
  
  // Find longest cave
  let longestCave = { name: 'None', length: 0 };
  if (cavesWithLength.length) {
    longestCave = cavesWithLength.reduce((longest, cave) => 
      parseFloat(cave.length) > parseFloat(longest.length) ? cave : longest, 
      cavesWithLength[0]);
  }
  
  // Calculate vertical statistics
  const cavesWithVertical = caveDataStore.filter(cave => 
    cave.vertical && !isNaN(parseFloat(cave.vertical)));
  const totalVertical = cavesWithVertical.reduce((sum, cave) => 
    sum + parseFloat(cave.vertical), 0);
  const avgVertical = cavesWithVertical.length ? 
    Math.round(totalVertical / cavesWithVertical.length) : 0;
  
  // Find deepest cave
  let deepestCave = { name: 'None', vertical: 0 };
  if (cavesWithVertical.length) {
    deepestCave = cavesWithVertical.reduce((deepest, cave) => 
      parseFloat(cave.vertical) > parseFloat(deepest.vertical) ? cave : deepest, 
      cavesWithVertical[0]);
  }
  
  // Find maximum water depth
  const cavesWithWater = caveDataStore.filter(cave => 
    (cave.waterDepth || cave.water) && 
    !isNaN(parseFloat(cave.waterDepth || cave.water)));
  let maxWaterDepth = 0;
  let deepestWaterCave = { name: 'None' };
  
  if (cavesWithWater.length) {
    deepestWaterCave = cavesWithWater.reduce((deepest, cave) => {
      const depth = parseFloat(cave.waterDepth || cave.water);
      return depth > parseFloat(deepest.waterDepth || deepest.water) ? cave : deepest;
    }, cavesWithWater[0]);
    maxWaterDepth = parseFloat(deepestWaterCave.waterDepth || deepestWaterCave.water);
  }
  
  // Update UI with dimension stats
  if (document.getElementById('avg-cave-length')) {
    document.getElementById('avg-cave-length').textContent = `${avgLength} ft`;
    document.getElementById('longest-cave').textContent =
      `${longestCave.name} (${parseFloat(longestCave.length)} ft)`;
    document.getElementById('avg-vertical').textContent = `${avgVertical} ft`;
    document.getElementById('deepest-cave').textContent =
      `${deepestCave.name} (${parseFloat(deepestCave.vertical)} ft)`;
    document.getElementById('max-water-depth').textContent =
      `${maxWaterDepth} ft (${deepestWaterCave.name})`;
  }

  // Every card above is created once (guarded on its own inner element not
  // existing yet) then just has its numbers refreshed on later calls, so
  // DOM order alone can't reflect a saved layout after the first run -
  // apply the show/hide + order preference every time instead, once the
  // full set of cards for this call is in place.
  ensureStatsPreferencesLoaded().then(applyStatsLayout);
}

// ---- Statistics card customization (show/hide, reorder) ---------------
// A personal display preference, not an admin feature - every account
// type (member, admin, webmaster) can hide cards they don't care about and
// reorder the rest. Saved to the account server-side (POST
// /api/stats-preferences) so it's the same on any device, not just this
// browser. Cards are positioned via the CSS `order` property rather than
// actually moving DOM nodes - .stats-grid is a CSS grid, which (like flex)
// honors `order` on its children, so this needs no DOM surgery and can't
// conflict with the create-once-then-refresh pattern every card above uses.
const STATS_CARD_TITLES = {
  'summary': 'Database Summary',
  'access-status': 'Access Status',
  'cave-types': 'Cave Types Distribution',
  'counties': 'Caves by County',
  'entry-status': 'Caves by Entry Status',
  'equipment': 'Equipment Requirements',
  'dimensions': 'Dimension Statistics',
  'geology': 'Geological Distribution',
  'hazards': 'Hazard Statistics',
  'elevation': 'Elevation Distribution',
  'historical-timeline': 'Cave Discovery Timeline',
  'documentation-coverage': 'Documentation Coverage',
  'top-contributors': 'Top Contributors',
  'map-status': 'Map / Survey Status',
  'submission-funnel': 'Submission Review Funnel',
};
// Matches the order each card is actually appended to the DOM the first
// time updateStatistics() runs - the fallback for any card not mentioned
// in a saved order (new cards added later, or before a layout is ever
// customized/saved) and what "Reset to Default" restores.
const STATS_CARD_DEFAULT_ORDER = [
  'summary', 'access-status', 'cave-types', 'counties',
  'entry-status', 'equipment', 'dimensions', 'geology',
  'hazards', 'elevation', 'historical-timeline', 'documentation-coverage',
  'top-contributors', 'map-status', 'submission-funnel',
];

let statsHiddenCards = [];
let statsCardOrder = [];
let statsPreferencesLoaded = false;
let statsPreferencesLoadingPromise = null;

function ensureStatsPreferencesLoaded() {
  if (statsPreferencesLoaded) return Promise.resolve();
  if (statsPreferencesLoadingPromise) return statsPreferencesLoadingPromise;
  statsPreferencesLoadingPromise = fetch('/api/stats-preferences', {
    headers: {
      'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
    }
  })
    .then(response => response.ok ? response.json() : { hidden: [], order: [] })
    .then(prefs => {
      statsHiddenCards = Array.isArray(prefs.hidden) ? prefs.hidden : [];
      statsCardOrder = Array.isArray(prefs.order) ? prefs.order : [];
      statsPreferencesLoaded = true;
    })
    .catch(error => {
      console.error('Error loading statistics preferences:', error);
      statsPreferencesLoaded = true; // fall back to the default layout rather than retrying forever
    });
  return statsPreferencesLoadingPromise;
}

function effectiveStatsOrder() {
  // Any card the saved order doesn't mention (never customized yet, or a
  // card added after the user last saved) falls back to its position in
  // the default order, placed after everything the saved order does cover.
  const known = statsCardOrder.filter(id => STATS_CARD_TITLES[id]);
  const missing = STATS_CARD_DEFAULT_ORDER.filter(id => !known.includes(id));
  return [...known, ...missing];
}

function applyStatsLayout() {
  const order = effectiveStatsOrder();
  document.querySelectorAll('#stats-grid .stats-card[data-card-id]').forEach(card => {
    const id = card.dataset.cardId;
    card.style.display = statsHiddenCards.includes(id) ? 'none' : '';
    const index = order.indexOf(id);
    card.style.order = index === -1 ? 999 : index;
  });
}

function toggleStatsCustomizeMode() {
  const panel = document.getElementById('stats-customize-panel');
  const isOpening = panel.style.display === 'none';
  panel.style.display = isOpening ? 'block' : 'none';
  if (isOpening) {
    ensureStatsPreferencesLoaded().then(renderStatsCustomizePanel);
  }
}

function renderStatsCustomizePanel() {
  const list = document.getElementById('stats-customize-list');
  list.innerHTML = '';
  const order = effectiveStatsOrder();

  order.forEach((id, index) => {
    const title = STATS_CARD_TITLES[id];
    if (!title) return;
    const row = document.createElement('div');
    row.style.cssText = 'display: flex; align-items: center; gap: 10px; padding: 6px 0; border-bottom: 1px solid #eee;';

    const checkboxLabel = document.createElement('label');
    checkboxLabel.style.cssText = 'display: flex; align-items: center; gap: 8px; flex: 1; cursor: pointer;';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !statsHiddenCards.includes(id);
    checkbox.onchange = () => {
      if (checkbox.checked) {
        statsHiddenCards = statsHiddenCards.filter(h => h !== id);
      } else if (!statsHiddenCards.includes(id)) {
        statsHiddenCards.push(id);
      }
      applyStatsLayout();
    };
    checkboxLabel.appendChild(checkbox);
    checkboxLabel.appendChild(document.createTextNode(title));
    row.appendChild(checkboxLabel);

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.textContent = '↑';
    upBtn.title = 'Move up';
    upBtn.disabled = index === 0;
    upBtn.onclick = () => {
      const current = effectiveStatsOrder();
      [current[index - 1], current[index]] = [current[index], current[index - 1]];
      statsCardOrder = current;
      applyStatsLayout();
      renderStatsCustomizePanel();
    };
    row.appendChild(upBtn);

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.textContent = '↓';
    downBtn.title = 'Move down';
    downBtn.disabled = index === order.length - 1;
    downBtn.onclick = () => {
      const current = effectiveStatsOrder();
      [current[index], current[index + 1]] = [current[index + 1], current[index]];
      statsCardOrder = current;
      applyStatsLayout();
      renderStatsCustomizePanel();
    };
    row.appendChild(downBtn);

    list.appendChild(row);
  });
}

async function saveStatsLayout() {
  const statusEl = document.getElementById('stats-layout-save-status');
  try {
    const response = await fetch('/api/stats-preferences', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
      },
      body: JSON.stringify({ hidden: statsHiddenCards, order: effectiveStatsOrder() })
    });
    const result = await response.json();
    if (response.ok && result.success) {
      statsCardOrder = result.statsPreferences.order;
      statsHiddenCards = result.statsPreferences.hidden;
      statusEl.textContent = 'Layout saved.';
      statusEl.style.color = 'green';
    } else {
      throw new Error(result.error || 'Failed to save layout');
    }
  } catch (error) {
    statusEl.textContent = 'Error: ' + error.message;
    statusEl.style.color = 'red';
  }
}

async function resetStatsLayout() {
  statsHiddenCards = [];
  statsCardOrder = [];
  applyStatsLayout();
  renderStatsCustomizePanel();
  await saveStatsLayout();
}

// Update equipment chart with real data
function createEquipmentChart(caveData) {
  const equipmentCtx = document.createElement('canvas');
  equipmentCtx.id = 'equipment-canvas';
  equipmentCtx.height = 220;
  document.getElementById('equipment-chart').innerHTML = '';
  document.getElementById('equipment-chart').appendChild(equipmentCtx);
  
  // Count equipment usage
  const equipmentCounts = {
    'B': 0, // Boat or flotation
    'D': 0, // Diving gear
    'H': 0, // Handline
    'K': 0, // Kneepads
    'L': 0, // Ladder
    'N': 0, // Normal speleo gear
    'R': 0, // Rope
    'S': 0, // Shovel/dig/blasting
    'W': 0, // Wetsuit
    'X': 0  // Other special equipment
  };
  
  // Map equipment codes to labels
  const equipmentLabels = {
    'B': 'Boat/Flotation',
    'D': 'Diving Gear',
    'H': 'Handline',
    'K': 'Kneepads',
    'L': 'Ladder',
    'N': 'Normal Gear',
    'R': 'Rope',
    'S': 'Shovel/Dig',
    'W': 'Wetsuit',
    'X': 'Special Equipment'
  };
  
  // Count how many caves need each type of equipment
  caveData.forEach(cave => {
    if (cave.equipment) {
      cave.equipment.forEach(code => {
        if (equipmentCounts.hasOwnProperty(code)) {
          equipmentCounts[code]++;
        }
      });
    }
  });
  
  // Convert to array for Chart.js
  const equipmentData = Object.keys(equipmentCounts)
    .filter(code => equipmentCounts[code] > 0) // Only include equipment that's used
    .map(code => ({
      equipment: equipmentLabels[code] || code,
      count: equipmentCounts[code]
    }))
    .sort((a, b) => b.count - a.count); // Sort by count descending
  
  // Create chart with Chart.js
  new Chart(equipmentCtx, {
    type: 'bar',
    data: {
      labels: equipmentData.map(item => item.equipment),
      datasets: [{
        label: 'Caves Requiring Equipment',
        data: equipmentData.map(item => item.count),
        backgroundColor: '#2a4d69',
        borderWidth: 1
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: {
          beginAtZero: true,
          ticks: {
            stepSize: 1
          }
        }
      },
      plugins: {
        legend: {
          display: false
        }
      }
    }
  });
}


// Create the cave types pie chart
function createCaveTypesChart(landCaves, underwaterCaves) {
  const caveTypesCtx = document.createElement('canvas');
  caveTypesCtx.id = 'cave-types-canvas';
  caveTypesCtx.height = 220;
  document.getElementById('cave-types-chart').innerHTML = '';
  document.getElementById('cave-types-chart').appendChild(caveTypesCtx);
  
  const chart = new Chart(caveTypesCtx, {
    type: 'pie',
    data: {
      labels: ['Land Caves', 'Underwater Caves'],
      datasets: [{
        data: [landCaves, underwaterCaves],
        backgroundColor: [
          '#1a9641',  // Green for land caves
          '#2c7fb8'   // Blue for underwater caves
        ],
        borderWidth: 1
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom'
        }
      }
    }
  });
}

// Create the counties bar chart
function createCountiesChart(caveData) {
  // Count caves by state+county pair - a bare county code can now collide
  // across states (e.g. two different states both using "AL" for one of
  // their counties), so the county code alone is no longer a safe key.
  const countyCounts = {};

  caveData.forEach(cave => {
    const resolved = resolveCaveStateAndCounty(cave);
    if (!resolved.county) return;
    const key = `${resolved.state || ''}|${resolved.county}`;
    countyCounts[key] = (countyCounts[key] || 0) + 1;
  });

  // Convert to arrays for Chart.js, highest count first.
  const keys = Object.keys(countyCounts).sort((a, b) => countyCounts[b] - countyCounts[a]);
  const counts = keys.map(key => countyCounts[key]);

  // Map state+county keys to display labels via the shared reference config
  // (getCountyName/getStateName - single source of truth, no more locally
  // hardcoded county lists).
  const countyLabels = keys.map(key => {
    const [state, county] = key.split('|');
    const countyName = getCountyName(state, county);
    return state ? `${countyName} (${state})` : countyName;
  });

  // Create the chart. With potentially 60+ counties, a responsive canvas
  // squeezed into the card's width would make Chart.js auto-skip most of
  // the labels to avoid overlap - instead, size the canvas by how many
  // bars there are (wide enough that every label gets its own space) and
  // let the card's #counties-chart wrapper (overflow-x: auto, see
  // styles.css) scroll horizontally to it.
  const container = document.getElementById('counties-chart');
  const minChartWidth = Math.max(container.clientWidth || 0, countyLabels.length * 55);

  const countiesCtx = document.createElement('canvas');
  countiesCtx.id = 'counties-canvas';
  countiesCtx.width = minChartWidth;
  countiesCtx.height = 240;
  countiesCtx.style.width = minChartWidth + 'px';
  countiesCtx.style.height = '240px';
  container.innerHTML = '';
  container.appendChild(countiesCtx);

  const chart = new Chart(countiesCtx, {
    type: 'bar',
    data: {
      labels: countyLabels,
      datasets: [{
        label: 'Caves per County',
        data: counts,
        backgroundColor: '#4b86b4',
        borderWidth: 1
      }]
    },
    options: {
      responsive: false,
      maintainAspectRatio: false,
      scales: {
        x: {
          ticks: {
            autoSkip: false,
            maxRotation: 60,
            minRotation: 45
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            stepSize: 1
          }
        }
      },
      plugins: {
        legend: {
          display: false
        }
      }
    }
  });
}

// Create the entry status pie chart
function createEntryStatusChart(commercial, government, private, other) {
  const entryStatusCtx = document.createElement('canvas');
  entryStatusCtx.id = 'entry-status-canvas';
  entryStatusCtx.height = 220;
  document.getElementById('entry-status-chart').innerHTML = '';
  document.getElementById('entry-status-chart').appendChild(entryStatusCtx);
  
  const chart = new Chart(entryStatusCtx, {
    type: 'doughnut',
    data: {
      labels: ['Commercial', 'Government', 'Private', 'Other'],
      datasets: [{
        data: [commercial, government, private, other],
        backgroundColor: [
          '#f46d43',  // Orange for commercial
          '#7b3294',  // Purple for government
          '#d53e4f',  // Red for private
          '#adcbe3'   // Light blue for other
        ],
        borderWidth: 1
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom'
        }
      }
    }
  });
}

// Load Chart.js once up front. Previously this also gated the ONLY place
// that attached the Statistics tab's click listener (inside
// chartScript.onload) - a real bug, not just a sandbox quirk: a click that
// happened before this external script finished loading over the network
// found no listener attached at all and did nothing, with no way to
// recover short of reloading the whole page. The tab-click handler now
// always calls updateStatistics() directly (see the main tab-click
// handler above); updateStatistics() itself waits for Chart.js to be
// ready (see the guard at its top) instead of the tab depending on load
// timing.
// Chart text and grid lines follow dark mode (the charts are canvases, so
// theme.js can't recolour them); redraw the Statistics tab on a switch.
function applyChartTheme() {
  if (typeof Chart === 'undefined') return;
  const dark = window.FCSTheme && FCSTheme.get() === 'dark';
  Chart.defaults.color = dark ? '#d5dde5' : '#666';
  Chart.defaults.borderColor = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)';
}
if (window.FCSTheme) FCSTheme.onChange(() => {
  applyChartTheme();
  const stats = document.getElementById('statistics');
  if (stats && stats.classList.contains('active') && typeof updateStatistics === 'function') updateStatistics();
});
document.addEventListener('DOMContentLoaded', function() {
  const chartScript = document.createElement('script');
  chartScript.src = '/js/vendor/chartjs-3.7.1/chart.min.js';
  document.head.appendChild(chartScript);

  // Also update statistics after login (if starting on the statistics tab)
  const loginBtn = document.getElementById('login-btn');
  if (loginBtn) {
    loginBtn.addEventListener('click', function() {
      setTimeout(function() {
        if (document.getElementById('statistics').classList.contains('active')) {
          updateStatistics();
        }
      }, 500);
    });
  }
});

    // Load the cave database from the authenticated API. This requires a
    // valid session token (see the fetch wrapper in <head>); called once on
    // page load (in case a token from an earlier session is still valid)
    // and again right after a successful login below.
    window.loadCaveDatabaseFromServer = function () {
      return fetch('/api/cave-database')
        .then(response => {
          if (!response.ok) {
            throw new Error(
              response.status === 401 || response.status === 403
                ? 'Not authenticated'
                : `Server unavailable (HTTP ${response.status})`
            );
          }
          return parseJsonResponse(response);
        })
        .then(data => {
          window.caveDatabase = data;
          window.caveDataStore = data.map(cave => {
            if (!cave.latitude || !cave.longitude) return null;
            return {
              ...cave,
              lat: parseFloat(cave.latitude),
              lng: parseFloat(cave.longitude)
            };
          }).filter(c => c !== null);

          console.log("Loaded fresh cave database with " + window.caveDataStore.length + " records");

          // Override the demo data function to use real data
          if (typeof createDemoCaveData === 'function') {
            window.originalCreateDemoCaveData = createDemoCaveData;

            createDemoCaveData = function() {
              return window.caveDataStore;
            };

            console.log("Replaced demo data with real cave database");
          }
          loadFcsDatabaseTable();
          if (typeof loadCavesToMap === 'function') loadCavesToMap();
        })
        .catch(error => {
          // Expected (and silent) for a visitor who hasn't logged in yet -
          // the database simply isn't loaded until they do.
          console.log('Cave database not loaded yet:', error.message);
        });
    };

    // Deliberately NOT loaded here on page load: this route requires a
    // valid session, so a request made before login is expected to fail,
    // and was previously attempted anyway "just in case" a token from an
    // earlier session was still valid. That never actually changed what
    // the user saw (the login form is always shown until they submit it
    // regardless), so it was pure noise - failed requests and misleading
    // console errors before anyone has logged in. completeLogin() below is
    // the only place this is called from now, once there's actually a
    // valid session to call it with.

function loadFcsDatabaseTable() {
      // Was a second, near-identical full-table-render copy of
      // displayFilteredData() below (same columns, same Actions buttons) -
      // consolidated so there's one paginated implementation instead of two
      // copies that could drift out of sync, and so the initial post-login
      // load gets the same pagination as a search/filter does. One
      // behavior change from consolidating: "Entrance No" now blanks
      // rather than defaulting to "1" when unset, matching
      // displayFilteredData's existing behavior - the two copies had
      // quietly disagreed on this.
      const displayData = window.caveDataStore || window.caveDatabase || [];
      displayFilteredData(displayData);
    }

  
    document.addEventListener("DOMContentLoaded", loadFcsDatabaseTable);

    // Export functions
    // Every export is registered with the server first (it's logged there and
    // gets an Export ID), then marked with the member's name, the date and that
    // ID, so a copy that turns up where it shouldn't can be traced back (Website
    // Management > Data Downloads). No registration, no file.
    async function registerExport(kind, caves, caveId) {
      const response = await fetch('/api/exports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, caves, ...(caveId ? { caveId } : {}) }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.exportId) throw new Error(data.error || 'the export could not be registered');
      data.when = new Date(data.at).toLocaleString();
      data.notice = `Florida Cave and Karst Survey - confidential cave location data. Exported for ${data.name} (${data.username}) on ${data.when}. ` +
        `Export ID ${data.exportId}. Do not share, publish or post this file.`;
      return data;
    }
    window.registerExport = registerExport;
    async function startExport(kind, caves, caveId) {
      try {
        return await registerExport(kind, caves, caveId);
      } catch (err) {
        alert('The export was stopped: ' + err.message + '. Please try again.');
        return null;
      }
    }
    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const xmlText = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    async function exportToCSV() {
      console.log("Exporting current cave database to CSV");
      const wm = await startExport('csv', caveDataStore.length);
      if (!wm) return;
      
      // Use the complete set of headers
      const headers = [
        'State', 'County', 'Cave ID', 'Record Type', 'Entrance No', 'Line No', 'Cave Name',
        'Township', 'Range', 'Section', 'Section Part', 'Sub-Part',
        'Location Accuracy', 'USGS Quad', 'Topo Symbol', 'Elevation',
        'Ownership', 'Entry Status', 'Equipment Needed', 'Entrance Type',
        'Field Indication', 'Location Info Type', 'Map Type', 'Map Status',
        'Geologic Formation', 'Topographic Province', 'Cave Length',
        'Vertical Extent', 'Max Water Depth', 'Deepest Pitch',
        'Latitude', 'Longitude', 'Exploration Possibility',
        'Reporter NSS #', 'Date YYMM', 'Cave Type', 'Hazardous Conditions', 
        'Hazard Notes', 'Owner/Entity Info', 'Export ID'
      ];
      
      // Convert caveDataStore to CSV format. The first line is the export's
      // notice, and every row carries its Export ID.
      const rows = [
        csvCell(wm.notice),
        headers.join(','),
        ...caveDataStore.map(cave => {
          const resolved = resolveCaveStateAndCounty(cave);
          // Build array of values in the same order as headers
          const values = [
            resolved.state || '',
            resolved.county || '',
            cave.id || '',
            cave.recordType || '',
            cave.entranceNumber || '1',
            cave.lineNumber || '',
            `"${(cave.name || '').replace(/"/g, '""')}"`, // Escape quotes in CSV
            cave.township || '',
            cave.range || '',
            cave.section || '',
            cave.sectionPart || '',
            cave.subPart || '',
            cave.locationAccuracy || '',
            cave.usgsQuad || '',
            cave.topoSymbol || '',
            cave.elevation || '',
            `"${(cave.ownership || '').replace(/"/g, '""')}"`,
            cave.entryStatus || '',
            Array.isArray(cave.equipment) ? cave.equipment.join('') : (cave.equipment || ''),
            cave.entranceType || '',
            cave.fieldIndication || '',
            cave.locationInfo || '',
            cave.mapType || '',
            cave.mapStatus || '',
            cave.geology || '',
            cave.topoProvince || '',
            cave.length || '',
            cave.vertical || '',
            cave.waterDepth || cave.water || '',
            cave.pitch || '',
            cave.latitude || cave.lat || '',
            cave.longitude || cave.lng || '',
            Array.isArray(cave.exploration) ? cave.exploration.join('') : (cave.exploration || ''),
            cave.reporter || cave.reporterNSS || '',
            cave.date || '',
            `"${cave.type || (cave.name && /spring|underwater|blue|grotto|sink|siphon/i.test(cave.name) ? 'Underwater Cave' : 'Land Cave')}"`,
            `"${cave.hazards ? [
              cave.hazards.badAir ? 'Bad Air' : '',
              cave.hazards.unstable ? 'Unstable' : '',
              cave.hazards.casualties ? 'Casualties' : '',
              cave.hazards.histoplasmosis ? 'Histoplasmosis' : ''
            ].filter(h => h).join(', ') : ''}"`,
            `"${(cave.hazards?.notes || '').replace(/"/g, '""')}"`,
            `"${(cave.ownerInfo || '').replace(/"/g, '""')}"`,
            wm.exportId
          ];
          
          return values.join(',');
        })
      ];
      
      const csvContent = rows.join('\n');
      
      // Create a download link
      const blob = new Blob([csvContent], { type: 'text/csv' });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `FCKS_Cave_Database_Export_${wm.exportId}.csv`;
      link.click();
    }

    // Update the Excel export function
    // The Excel library (880 KB) is only needed here, so it's loaded the
    // first time someone exports rather than on every visit to the site.
    let xlsxLoading = null;
    function loadXlsx() {
      if (window.XLSX) return Promise.resolve();
      if (!xlsxLoading) {
        xlsxLoading = new Promise(function(resolve, reject) {
          const sc = document.createElement('script');
          sc.src = '/js/vendor/xlsx-0.18.5/xlsx.full.min.js';
          sc.onload = function() { resolve(); };
          sc.onerror = function() { xlsxLoading = null; reject(new Error('Could not load the Excel library. Check your connection and try again.')); };
          document.head.appendChild(sc);
        });
      }
      return xlsxLoading;
    }
    async function exportToExcel() {
      try { await loadXlsx(); } catch (err) { alert(err.message); return; }
      const wm = await startExport('excel', caveDataStore.length);
      if (!wm) return;
      // Use the complete set of headers
      const headers = [
        'State', 'County', 'Cave ID', 'Record Type', 'Entrance No', 'Line No', 'Cave Name',
        'Township', 'Range', 'Section', 'Section Part', 'Sub-Part',
        'Location Accuracy', 'USGS Quad', 'Topo Symbol', 'Elevation',
        'Ownership', 'Entry Status', 'Equipment Needed', 'Entrance Type',
        'Field Indication', 'Location Info Type', 'Map Type', 'Map Status',
        'Geologic Formation', 'Topographic Province', 'Cave Length',
        'Vertical Extent', 'Max Water Depth', 'Deepest Pitch',
        'Latitude', 'Longitude', 'Exploration Possibility',
        'Reporter NSS #', 'Date YYMM', 'Cave Type', 'Hazardous Conditions', 
        'Hazard Notes', 'Owner/Entity Info', 'Export ID'
      ];
      
      // First convert our data to a format XLSX can understand, including all fields
      const data = [
        headers,
        ...caveDataStore.map(cave => {
          const resolved = resolveCaveStateAndCounty(cave);
          return [
          resolved.state || '',
          resolved.county || '',
          cave.id || '',
          cave.recordType || '',
          cave.entranceNumber || '1',
          cave.lineNumber || '',
          cave.name || '',
          cave.township || '',
          cave.range || '',
          cave.section || '',
          cave.sectionPart || '',
          cave.subPart || '',
          cave.locationAccuracy || '',
          cave.usgsQuad || '',
          cave.topoSymbol || '',
          cave.elevation || '',
          cave.ownership || '',
          cave.entryStatus || '',
          Array.isArray(cave.equipment) ? cave.equipment.join('') : (cave.equipment || ''),
          cave.entranceType || '',
          cave.fieldIndication || '',
          cave.locationInfo || '',
          cave.mapType || '',
          cave.mapStatus || '',
          cave.geology || '',
          cave.topoProvince || '',
          cave.length || '',
          cave.vertical || '',
          cave.waterDepth || cave.water || '',
          cave.pitch || '',
          cave.latitude || cave.lat || '',
          cave.longitude || cave.lng || '',
          Array.isArray(cave.exploration) ? cave.exploration.join('') : (cave.exploration || ''),
          cave.reporter || cave.reporterNSS || '',
          cave.date || '',
          cave.type || (cave.name && /spring|underwater|blue|grotto|sink|siphon/i.test(cave.name) ? 'Underwater Cave' : 'Land Cave'),
          cave.hazards ? [
            cave.hazards.badAir ? 'Bad Air' : '',
            cave.hazards.unstable ? 'Unstable' : '',
            cave.hazards.casualties ? 'Casualties' : ''
          ].filter(h => h).join(', ') : '',
          cave.hazards?.notes || '',
          cave.ownerInfo || '',
          wm.exportId
          ];
        })
      ];

      // Create a worksheet
      const ws = XLSX.utils.aoa_to_sheet(data);
      
      // Auto-size columns
      const colWidths = data[0].map((h, i) => {
        return {
          wch: Math.max(
            h.length,
            ...data.slice(1).map(row => String(row[i] || '').length)
          )
        };
      });
      ws['!cols'] = colWidths;
      
      // Create a workbook: the export's notice first, then the data (every row
      // carrying the Export ID), with the same notice in the file's properties
      const wb = XLSX.utils.book_new();
      const about = XLSX.utils.aoa_to_sheet([
        ['Florida Cave and Karst Survey - confidential cave location data'],
        [],
        ['Exported for', `${wm.name} (${wm.username})`],
        ['Date', wm.when],
        ['Export ID', wm.exportId],
        [],
        ['Do not share, publish or post this file. Every export is logged and marked with who it was made for.'],
      ]);
      about['!cols'] = [{ wch: 16 }, { wch: 60 }];
      XLSX.utils.book_append_sheet(wb, about, "About this export");
      XLSX.utils.book_append_sheet(wb, ws, "FCKS Database");
      wb.Props = { Title: 'Florida Cave and Karst Survey export ' + wm.exportId, Author: wm.name, Subject: 'Confidential cave location data', Comments: wm.notice };
      
      // Generate the Excel file and trigger download
      XLSX.writeFile(wb, `FCKS_Cave_Database_${wm.exportId}.xlsx`);
    }

    // Format a date string
    function formatDate(dateString) {
      const date = new Date(dateString);
      return date.toLocaleDateString() + ' ' + date.toLocaleTimeString();
    }

    // Capitalize the first letter of a string
    function capitalizeFirstLetter(string) {
      return string.charAt(0).toUpperCase() + string.slice(1);
    }

    // Client-side mirror of resolveCaveStateAndCounty() in server.js - same
    // reasoning: the authoritative source of a cave's state/county is now
    // the explicit fields on the record; this only fills in whichever of
    // those a legacy Florida record (written before the fields existed) is
    // missing, parsed out of its ID.
    const LEGACY_FLORIDA_ID_RE = /^F([A-Z]{2})\d+$/;
    function resolveCaveStateAndCounty(cave) {
      if (!cave) return { state: null, county: null };
      let state = cave.state || null;
      let county = cave.county || null;
      if ((!state || !county) && cave.id) {
        // Match against the base ID (suffix letter stripped, see
        // caveBaseId above) - a legacy lettered-suffix sibling record
        // (FJK0227a) predates the explicit state/county fields just like
        // its unsuffixed peers, and without this its state/county
        // silently resolved to null, dropping it from state-scoped counts.
        const match = caveBaseId(cave.id).match(LEGACY_FLORIDA_ID_RE);
        if (match) {
          state = state || 'FL';
          county = county || match[1];
        }
      }
      return { state, county };
    }

    // Returns the full name for a state code (e.g. "FL" -> "Florida"), or
    // the code itself if the reference config hasn't loaded yet.
    function getStateName(stateCode) {
      const state = (window.statesConfigCache || []).find(s => s.code === stateCode);
      return state ? state.name : stateCode;
    }

    // Returns the county list ([{code, name}, ...]) for a state code, or []
    // if unknown/not loaded yet.
    function getCountiesForState(stateCode) {
      const state = (window.statesConfigCache || []).find(s => s.code === stateCode);
      return state ? state.counties : [];
    }

    // Get county name from state + county code. Replaces what used to be 3
    // separate hardcoded copies of Florida's county list (this function,
    // createCountiesChart(), and a duplicate of this function) - all three
    // now come from the same shared state/county reference config.
    function getCountyName(stateCode, countyCode) {
      const county = getCountiesForState(stateCode).find(c => c.code === countyCode);
      return county ? county.name : countyCode;
    }

    // Populates a <select> with every state from the reference config, and
    // (if the caller passes it) restricts the options to just the given
    // list of state codes - used to limit a scoped member's state pickers
    // to their allowedStates instead of every state in the system.
    function populateStateSelect(selectEl, { includeAllOption = false, restrictToCodes = null } = {}) {
      if (!selectEl) return;
      const states = (window.statesConfigCache || [])
        .filter(s => !restrictToCodes || restrictToCodes.includes(s.code));
      const previousValue = selectEl.value;
      selectEl.innerHTML =
        (includeAllOption ? '<option value="all">All States</option>' : '<option value="">Select a state</option>') +
        states.map(s => `<option value="${s.code}">${s.name}</option>`).join('');
      if ([...selectEl.options].some(o => o.value === previousValue)) {
        selectEl.value = previousValue;
      }
    }

    // Populates a <select> with the counties for one state (or clears it to
    // just the placeholder if no state is chosen / "all" is selected).
    function populateCountySelect(selectEl, stateCode, { includeAllOption = false } = {}) {
      if (!selectEl) return;
      const placeholder = includeAllOption ? '<option value="all">All Counties</option>' : '<option value="">Select a county</option>';
      if (!stateCode || stateCode === 'all') {
        selectEl.innerHTML = placeholder;
        return;
      }
      const counties = getCountiesForState(stateCode).slice().sort((a, b) => a.name.localeCompare(b.name));
      selectEl.innerHTML = placeholder + counties.map(c => `<option value="${c.code}">${c.name}</option>`).join('');
    }

    // Sets up every state/county <select> pair on the page after login:
    // fills each state select from the reference config (restricted to the
    // logged-in member's allowedStates, unrestricted for admin/webmaster -
    // see sessionStorage's "allowedStates", set in completeLogin()), wires
    // each one to cascade into its paired county select, and does an
    // initial populate. Safe to call more than once.
    async function initializeStateSelectors() {
      await loadStatesConfig();

      let restrictToCodes = null;
      try {
        const stored = JSON.parse(sessionStorage.getItem('allowedStates') || 'null');
        if (Array.isArray(stored)) restrictToCodes = stored;
      } catch (e) {
        restrictToCodes = null;
      }

      const pairs = [
      ];

      pairs.forEach(({ stateId, countyId, includeAllOption, onChange }) => {
        const stateSelect = document.getElementById(stateId);
        const countySelect = document.getElementById(countyId);
        if (!stateSelect) return;

        const previousValue = stateSelect.value;
        populateStateSelect(stateSelect, { includeAllOption, restrictToCodes });
        if ([...stateSelect.options].some(o => o.value === previousValue)) {
          stateSelect.value = previousValue;
        }

        if (!stateSelect.dataset.cascadeWired) {
          stateSelect.addEventListener('change', () => {
            populateCountySelect(countySelect, stateSelect.value, { includeAllOption });
            if (onChange) onChange();
          });
          stateSelect.dataset.cascadeWired = 'true';
        }

        populateCountySelect(countySelect, stateSelect.value, { includeAllOption });
      });

      // Same deal for Edit Cave Data's county field, which dropped its
      // paired state picker for the same reason - just Florida's counties.
      const editCountySelect = document.getElementById('edit-county');
      if (editCountySelect) {
        const previousEditCountyValue = editCountySelect.value;
        populateCountySelect(editCountySelect, 'FL');
        if ([...editCountySelect.options].some(o => o.value === previousEditCountyValue)) {
          editCountySelect.value = previousEditCountyValue;
        }
      }

      // The Cave Database tab's county filter: this site only covers
      // Florida, so there's no state picker - just Florida's counties.
      const dbCountySelect = document.getElementById('database-filter-county');
      if (dbCountySelect) {
        const previousDbCountyValue = dbCountySelect.value || 'all';
        populateCountySelect(dbCountySelect, 'FL', { includeAllOption: true });
        dbCountySelect.value = [...dbCountySelect.options].some(o => o.value === previousDbCountyValue) ? previousDbCountyValue : 'all';
      }

      // The Interactive Map's county filter isn't part of a state/county
      // cascade (there's no state picker next to it - this site only ever
      // covers Florida) - just populate it with Florida's counties directly.
      const mapCountySelect = document.getElementById('map-filter-county');
      if (mapCountySelect) {
        const previousMapCountyValue = mapCountySelect.value || 'all';
        populateCountySelect(mapCountySelect, 'FL', { includeAllOption: true });
        mapCountySelect.value = [...mapCountySelect.options].some(o => o.value === previousMapCountyValue)
          ? previousMapCountyValue
          : 'all';
      }
    }

    // ---- Website Management: maintenance mode + notification banner ----
    //
    // GET /api/site-status is public (no login needed) - it backs both the
    // top-of-page banner (shown to every visitor, logged in or not) and the
    // Website Management tab's own display of the current settings.

    const BANNER_COLOR_STYLES = {
      red: 'background:#f8d7da; color:#721c24; border-bottom:2px solid #f5c6cb;',
      yellow: 'background:#fff3cd; color:#856404; border-bottom:2px solid #ffeeba;',
    };

    // Renders the site-wide banner bar at the very top of the page. Uses
    // bannerHtml, not the raw bannerMessage - that field already comes back
    // sanitized from the server (see bannerMessageToHtml() in server.js),
    // with plain URLs turned into real <a> links and everything else
    // stripped, so it's safe to drop in via innerHTML here.
    // A logged-in user can close the banner; it stays closed until they next
    // log in (completeLogin() clears this), or until the message changes.
    const DISMISSED_BANNER_KEY = 'dismissedBanner';
    function isLoggedIn() {
      try { return !!sessionStorage.getItem('sessionToken'); } catch (e) { return false; }
    }
    function renderSiteBanner(status) {
      const bannerEl = document.getElementById('site-banner');
      if (!bannerEl) return;
      let dismissed = null;
      try { dismissed = sessionStorage.getItem(DISMISSED_BANNER_KEY); } catch (e) { dismissed = null; }
      const closedForThisLogin = isLoggedIn() && status && dismissed === status.bannerHtml;
      if (status && status.bannerEnabled && status.bannerHtml && !closedForThisLogin) {
        bannerEl.style.cssText = 'position: relative; padding: 8px 40px 8px 16px; text-align: center; font-size: 0.9em; display: block; ' +
          (BANNER_COLOR_STYLES[status.bannerColor] || BANNER_COLOR_STYLES.yellow);
        bannerEl.innerHTML = status.bannerHtml;
        if (isLoggedIn()) {
          const close = document.createElement('button');
          close.type = 'button';
          close.textContent = '\u00d7';
          close.setAttribute('aria-label', 'Close this notice until you next log in');
          close.title = 'Close until you next log in';
          close.style.cssText = 'position: absolute; top: 50%; right: 8px; transform: translateY(-50%); width: 28px; height: 28px; padding: 0; ' +
            'border: none; border-radius: 50%; background: rgba(0,0,0,0.08); color: inherit; font-size: 18px; line-height: 28px; cursor: pointer;';
          close.addEventListener('click', () => {
            try { sessionStorage.setItem(DISMISSED_BANNER_KEY, status.bannerHtml); } catch (e) { /* storage blocked: just hide it */ }
            bannerEl.style.display = 'none';
            bannerEl.innerHTML = '';
          });
          bannerEl.appendChild(close);
        }
      } else {
        bannerEl.style.display = 'none';
        bannerEl.innerHTML = '';
      }
    }

    // The Donate button starts hidden and is shown, with the PayPal link set
    // in Website Management, unless a webmaster has turned it off
    function applyDonateVisibility(status) {
      const link = document.getElementById('donate-link');
      if (!link || !status) return;
      const url = /^https:\/\/(www\.)?paypal\.(com|me)\//.test(status.donateUrl || '') ? status.donateUrl : null;
      if (url) link.href = url;
      link.style.display = status.donateHidden || !url ? 'none' : '';
    }

    // Website Management: the links the PayPal setting makes, to try them
    function renderPaypalPreview(cfg) {
      const box = document.getElementById('paypal-preview');
      if (!box || !cfg) return;
      box.textContent = '';
      const add = (label, url) => {
        if (!/^https:\/\/(www\.)?paypal\.(com|me)\//.test(url || '')) return;
        const a = document.createElement('a');
        a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.textContent = label;
        box.appendChild(a);
        box.appendChild(document.createTextNode('  '));
      };
      box.appendChild(document.createTextNode('Try them: '));
      add('Donate link \u2197', cfg.donateUrl);
      add('A dues payment link \u2197', cfg.duesExampleUrl);
    }

    // Fetches the current site status. Always renders the top banner;
    // callers that also need maintenance-mode info (completeLogin(),
    // loadWebsiteManagementSettings()) read the resolved status object.
    async function loadSiteStatus() {
      try {
        const response = await fetch('/api/site-status');
        const status = await parseJsonResponse(response);
        renderSiteBanner(status);
        applyDonateVisibility(status);
        if (window.FCSTips && FCSTips.setSiteStatus) FCSTips.setSiteStatus(status);
        return status;
      } catch (error) {
        console.error('Error loading site status:', error);
        return null;
      }
    }

    // Replaces the dashboard's tabs with a plain-text maintenance notice for
    // a member who reached the app (via /portal) while maintenance mode is
    // on. Admin/webmaster are never blocked here - the server-side gate in
    // server.js only ever blocks non-admin/webmaster roles too, this is
    // just the friendlier client-side equivalent so a blocked member sees
    // one clear message instead of a dashboard where every tab's data
    // fails to load with 503s.
    function showMaintenanceBlockForMember(message) {
      const tabContainer = document.querySelector('.tab-container');
      if (tabContainer) tabContainer.style.display = 'none';

      let blockEl = document.getElementById('maintenance-block-message');
      if (!blockEl) {
        blockEl = document.createElement('div');
        blockEl.id = 'maintenance-block-message';
        blockEl.style.cssText = 'max-width:700px; margin:40px auto; padding:30px; background:#fff3cd; border:1px solid #ffeeba; border-radius:8px; text-align:center;';
        const dashboard = document.getElementById('dashboard');
        if (dashboard) dashboard.appendChild(blockEl);
      }
      blockEl.innerHTML = '';
      const h = document.createElement('h3');
      h.textContent = 'Site Under Maintenance';
      const p = document.createElement('p');
      p.textContent = message || 'The site is temporarily unavailable while we perform maintenance. Please check back soon.';
      blockEl.appendChild(h);
      blockEl.appendChild(p);
      blockEl.style.display = 'block';
    }

    // Show/hide the Website Management tab (webmaster only, same pattern as
    // Account Management) and fill in the /portal link so a webmaster who
    // is about to turn maintenance mode on can see exactly where to go
    // afterward. Called from completeLogin().
    function toggleWebsiteManagementTabVisibility() {
      const tab = document.getElementById('website-management-tab');
      const currentRole = FCSRole.get();
      if (tab) tab.style.display = (currentRole === 'webmaster') ? 'block' : 'none';
      // Count of new security alerts on the tab, refreshed every few minutes
      if (currentRole === 'webmaster') {
        loadSecurityAlerts({ badgeOnly: true });
        if (!window.__securityAlertTimer) window.__securityAlertTimer = setInterval(() => {
          if (FCSRole.get() === 'webmaster' && sessionStorage.getItem('sessionToken')) loadSecurityAlerts({ badgeOnly: true });
        }, 3 * 60 * 1000);
      }

      const portalUrlDisplay = document.getElementById('portal-url-display');
      if (portalUrlDisplay) portalUrlDisplay.textContent = window.location.origin + '/portal';
    }

    function setSecurityAlertCount(n) {
      const tab = document.getElementById('website-management-tab');
      if (tab) {
        let badge = tab.querySelector('.sa-tab-count');
        if (!badge) { badge = document.createElement('span'); badge.className = 'sa-tab-count'; badge.title = 'New security alerts'; tab.appendChild(badge); }
        badge.textContent = String(n);
        badge.hidden = !n;
      }
      const head = document.getElementById('security-alerts-new');
      if (head) { head.textContent = n ? `${n} new` : ''; head.hidden = !n; }
    }

    async function loadSecurityAlerts({ badgeOnly = false } = {}) {
      const list = document.getElementById('security-alerts-list');
      try {
        const response = await fetch('/api/security-alerts');
        if (!response.ok) throw new Error('Could not load security alerts');
        const data = await response.json();
        setSecurityAlertCount(data.unreviewed || 0);
        if (badgeOnly || !list) return;
        renderSecurityAlerts(data);
      } catch (error) {
        if (!badgeOnly && list) list.textContent = error.message;
      }
    }

    // How often the lockout ("magic word") screen was shown, by version
    function renderLockoutCounts(l) {
      const box = document.getElementById('lockout-counts');
      if (!box || !l) return;
      const n = (v) => Number(v) || 0;
      const row = (label, k) => `<tr><th scope="row" style="text-align: left; padding: 4px 10px 4px 0;">${label}</th>` +
        ['today', 'week', 'month', 'total'].map(p => `<td style="text-align: right; padding: 4px 10px;">${n(l[p] && l[p][k])}</td>`).join('') + '</tr>';
      box.innerHTML = `
        <div style="border: 1px solid #ccc; border-radius: 6px; padding: 10px; background: rgba(0,0,0,0.02);">
          <strong>&#129430; &ldquo;You didn&rsquo;t say the magic word&rdquo; screen shown</strong>
          <table style="border-collapse: collapse; margin-top: 6px; font-size: 14px;">
            <thead><tr><th></th><th style="padding: 4px 10px; text-align: right;">Today</th><th style="padding: 4px 10px; text-align: right;">Last 7 days</th><th style="padding: 4px 10px; text-align: right;">Last 30 days</th><th style="padding: 4px 10px; text-align: right;">All time</th></tr></thead>
            <tbody>${row('Wrong passwords', 'password')}${row('Hacking attempts', 'attack')}${row('Opened directly', 'curious')}</tbody>
          </table>
          <div style="color: #666; font-size: 12px; margin-top: 6px;">Counted since ${escapeStatsHtml(new Date(l.since).toLocaleDateString())}. Wrong passwords: locked out after too many wrong passwords in a row, or a session ended for wrong passwords. Hacking attempts: blocked attacks, restricted accounts and programs caught by the trap link. Opened directly: someone curious or a bot opening the screen's address without being sent there (the Magic Word link on this site isn&rsquo;t counted). A reload within 2 minutes counts once.</div>
          ${recentLockouts(l.recent)}
        </div>`;
    }
    function recentLockouts(recent) {
      if (!Array.isArray(recent) || !recent.length) return '';
      const kinds = { password: 'Wrong passwords', attack: 'Hacking attempt', curious: 'Opened directly' };
      const rows = recent.map(r => `<tr>
          <td style="padding: 3px 8px 3px 0; white-space: nowrap;">${escapeStatsHtml(new Date(r.at).toLocaleString())}</td>
          <td style="padding: 3px 8px; font-family: monospace;">${escapeStatsHtml(r.ip)}</td>
          <td style="padding: 3px 8px;">${escapeStatsHtml(kinds[r.mode] || r.mode)}</td>
          <td style="padding: 3px 8px;">${r.who ? escapeStatsHtml(r.who) : '&mdash;'}</td>
          <td style="padding: 3px 0 3px 8px; color: #666; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeStatsHtml(r.agent || '')}">${escapeStatsHtml(r.agent || '')}</td>
        </tr>`).join('');
      return `<details style="margin-top: 8px;"><summary style="cursor: pointer;">Recent (${recent.length}): who saw it, with IP addresses</summary>
        <div style="overflow-x: auto;"><table style="border-collapse: collapse; margin-top: 6px; font-size: 13px;">
          <thead><tr><th style="text-align: left; padding: 3px 8px 3px 0;">When</th><th style="text-align: left; padding: 3px 8px;">IP address</th><th style="text-align: left; padding: 3px 8px;">Why</th><th style="text-align: left; padding: 3px 8px;">Account tried</th><th style="text-align: left; padding: 3px 0 3px 8px;">Browser / tool</th></tr></thead>
          <tbody>${rows}</tbody></table></div></details>`;
    }

    function renderSecurityAlerts(data) {
      renderLockoutCounts(data.lockouts);
      const list = document.getElementById('security-alerts-list');
      const labels = data.categoryLabels || {};
      const reviewedAt = data.reviewedAt ? new Date(data.reviewedAt).getTime() : 0;
      const fmt = (iso) => new Date(iso).toLocaleString();
      if (!data.groups || !data.groups.length) {
        list.innerHTML = '<p style="color: #2e7d32; margin: 0;">No attacks detected.</p>';
        return;
      }
      list.innerHTML = data.groups.map(g => {
        const cats = Object.entries(g.categories)
          .map(([c, n]) => `<span class="sa-chip">${escapeStatsHtml(labels[c] || c)}${n > 1 ? ' &times;' + n : ''}</span>`).join('');
        const events = g.events.map(e => `
          <div class="sa-event">
            <div><strong>${escapeStatsHtml(fmt(e.at))}</strong> &middot; <code>${escapeStatsHtml(e.method + ' ' + e.url)}</code>${new Date(e.at).getTime() > reviewedAt ? ' <span class="sa-sev high">new</span>' : ''}</div>
            ${e.samples.map(sm => `<div>${escapeStatsHtml(labels[sm.category] || sm.category)}${sm.field ? ' in ' + escapeStatsHtml(sm.field) : ''}: <code>${escapeStatsHtml(sm.sample)}</code></div>`).join('')}
            ${e.detail ? `<div>${escapeStatsHtml(e.detail)}</div>` : ''}
            <div class="sa-meta">Browser/tool: ${escapeStatsHtml(e.userAgent || '(none given)')}</div>
          </div>`).join('');
        return `
          <div class="sa-group sev-${escapeStatsHtml(g.severity)}${g.unreviewed ? ' unreviewed' : ''}">
            <div class="sa-head">
              <span class="sa-ip">${escapeStatsHtml(g.ip)}</span>
              <span class="sa-sev ${escapeStatsHtml(g.severity)}">${escapeStatsHtml(g.severity)}</span>
              ${g.unreviewed ? `<span class="sa-sev high">${g.unreviewed} new</span>` : ''}
              <span class="sa-meta">${g.count} event${g.count === 1 ? '' : 's'}${g.notLogged ? ` (+${g.notLogged} more not logged this hour)` : ''} &middot; first ${escapeStatsHtml(fmt(g.firstAt))} &middot; last ${escapeStatsHtml(fmt(g.lastAt))}</span>
            </div>
            <div class="sa-who ${escapeStatsHtml(g.whoType)}">${escapeStatsHtml(g.who)}</div>
            <div>${cats}</div>
            <details><summary>Show the latest ${g.events.length} request${g.events.length === 1 ? '' : 's'}</summary>${events}</details>
          </div>`;
      }).join('');
    }

    async function markSecurityAlertsReviewed() {
      try {
        const response = await fetch('/api/security-alerts/reviewed', { method: 'POST' });
        if (!response.ok) throw new Error('Could not mark them as reviewed');
        loadSecurityAlerts();
      } catch (error) {
        document.getElementById('security-alerts-status').textContent = error.message;
      }
    }

    async function clearSecurityAlerts() {
      if (!confirm('Clear the whole security alert log? This can\'t be undone.')) return;
      try {
        const response = await fetch('/api/security-alerts', { method: 'DELETE' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not clear the log');
        document.getElementById('security-alerts-status').textContent = `Cleared ${result.removed} event${result.removed === 1 ? '' : 's'}.`;
        loadSecurityAlerts();
      } catch (error) {
        document.getElementById('security-alerts-status').textContent = error.message;
      }
    }

    function copyPortalUrl() {
      const url = window.location.origin + '/portal';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(() => alert('Copied: ' + url)).catch(() => alert(url));
      } else {
        alert(url);
      }
    }

    // Tabs a webmaster is allowed to hide site-wide, and the label each
    // shows in the tab bar - kept in sync with HIDEABLE_TABS in server.js
    // (which is the actual source of truth/validation; this is just for
    // building the checkbox list and the on-page labels). Account
    // Management and Website Management are deliberately not here, same
    // reason as server.js: hiding either would remove the only way back.
    const HIDEABLE_TAB_DEFS = [
      { id: 'pending-submissions', label: 'Pending Submissions' },
      { id: 'approved-submissions', label: 'Approved Submissions' },
      { id: 'cave-database', label: 'Cave Database' },
      { id: 'map-tab', label: 'Interactive Map' },
      { id: 'statistics', label: 'Statistics' },
      { id: 'edit-cave-tab', label: 'Edit Cave Data' },
      { id: 'cave-maps-section', label: 'Cave Maps' },
      { id: 'narrative-tab', label: 'Narrative' },
      { id: 'cave-profile', label: 'Cave Profile (opened from a cave, not a tab)' },
    ];

    function renderTabVisibilityList(hiddenTabs) {
      const container = document.getElementById('tab-visibility-list');
      if (!container) return;
      const hiddenSet = new Set(hiddenTabs || []);
      container.innerHTML = HIDEABLE_TAB_DEFS.map(({ id, label }) => `
        <label style="display: flex; align-items: center; gap: 8px;">
          <input type="checkbox" class="tab-visibility-checkbox" data-tab-id="${id}" style="width: 18px; height: 18px;" ${hiddenSet.has(id) ? '' : 'checked'}>
          ${label}
        </label>
      `).join('');
    }

    async function saveTabVisibility() {
      const statusEl = document.getElementById('tab-visibility-save-status');
      const hiddenTabs = Array.from(document.querySelectorAll('.tab-visibility-checkbox'))
        .filter(cb => !cb.checked)
        .map(cb => cb.dataset.tabId);

      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hiddenTabs }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');
        if (statusEl) {
          statusEl.textContent = hiddenTabs.length === 0
            ? 'Saved. Every tab is visible.'
            : `Saved. ${hiddenTabs.length} tab${hiddenTabs.length === 1 ? '' : 's'} hidden.`;
          statusEl.style.color = 'green';
        }
        applyHiddenTabs(hiddenTabs);
      } catch (error) {
        console.error('Error saving tab visibility:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    // Parts of the Interactive Map tab a webmaster can hide from everyone else - kept in sync with
    // HIDEABLE_MAP_TOOLS in server.js. Each matches a data-map-tool="..." section on the map tab.
    const HIDEABLE_MAP_TOOL_DEFS = [
      { id: 'cave-map-overlays', label: 'Add Cave Map Overlay (and the active overlays list)' },
      { id: 'cave-map-upload', label: 'Upload Cave Maps' },
      { id: 'georeferencer', label: 'Map Georeferencer link (and the georeferencer page itself)' },
      { id: 'reported-sinkholes', label: 'Reported sinkholes layer (Florida subsidence reports)' },
    ];

    function renderMapToolVisibilityList(hiddenMapTools) {
      const container = document.getElementById('map-tool-visibility-list');
      if (!container) return;
      const hiddenSet = new Set(hiddenMapTools || []);
      container.textContent = '';
      HIDEABLE_MAP_TOOL_DEFS.forEach(({ id, label }) => {
        const row = document.createElement('label');
        row.style.cssText = 'display: flex; align-items: center; gap: 8px;';
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.className = 'map-tool-visibility-checkbox'; cb.dataset.toolId = id;
        cb.style.cssText = 'width: 18px; height: 18px;';
        cb.checked = !hiddenSet.has(id);
        row.appendChild(cb); row.appendChild(document.createTextNode(label));
        container.appendChild(row);
      });
    }

    async function resetCaveJumpScoreboard() {
      const statusEl = document.getElementById('cave-jump-reset-status');
      if (!confirm('Reset the Cave Jump scoreboard? Every score on the Top 10 will be removed.')) return;
      try {
        const response = await fetch('/api/cave-jump/scores', { method: 'DELETE' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Reset failed');
        statusEl.textContent = result.removed
          ? `Scoreboard reset. ${result.removed} score${result.removed === 1 ? '' : 's'} removed.`
          : 'Scoreboard reset. It was already empty.';
        statusEl.style.color = 'green';
      } catch (error) {
        console.error('Error resetting Cave Jump scoreboard:', error);
        statusEl.textContent = 'Error: ' + error.message;
        statusEl.style.color = '#b00';
      }
    }

    async function saveMapToolVisibility() {
      const statusEl = document.getElementById('map-tool-visibility-save-status');
      const hiddenMapTools = Array.from(document.querySelectorAll('.map-tool-visibility-checkbox'))
        .filter(cb => !cb.checked)
        .map(cb => cb.dataset.toolId);
      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hiddenMapTools }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');
        if (statusEl) {
          statusEl.textContent = hiddenMapTools.length === 0
            ? 'Saved. Every map tool is visible to everyone.'
            : `Saved. ${hiddenMapTools.length} map tool${hiddenMapTools.length === 1 ? ' is' : 's are'} now webmaster-only.`;
          statusEl.style.color = 'green';
        }
        applyHiddenMapTools(hiddenMapTools);
      } catch (error) {
        console.error('Error saving map tool visibility:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    // Hides the chosen map-tab sections from everyone but webmasters. A webmaster keeps them, with a
    // note saying who can't see them, so it's clear why a member might say they're missing.
    function applyHiddenMapTools(hiddenMapTools) {
      const hiddenSet = new Set(hiddenMapTools || []);
      const isWebmaster = (FCSRole.get()) === 'webmaster';
      document.querySelectorAll('[data-map-tool]').forEach(section => {
        const hidden = hiddenSet.has(section.dataset.mapTool);
        section.style.display = hidden && !isWebmaster ? 'none' : '';
        let note = section.querySelector(':scope > .map-tool-hidden-note');
        if (hidden && isWebmaster) {
          if (!note) {
            note = document.createElement('div');
            note.className = 'map-tool-hidden-note';
            note.style.cssText = 'flex-basis: 100%; font-size: 12px; font-weight: 600; color: #92400e; background: #fef3c7; border-radius: 4px; padding: 3px 8px; margin-bottom: 6px; align-self: flex-start;';
            note.textContent = 'Hidden from everyone but webmasters (Website Management)';
            section.insertBefore(note, section.firstChild);
          }
        } else if (note) {
          note.remove();
        }
      });
    }

    // Hides/shows the tab bar itself to match the current hiddenTabs list -
    // applied right after login, for every role (unlike maintenance mode,
    // which only blocks members). If the tab that's currently active just
    // got hidden (e.g. a webmaster hid it in another session and this
    // session only just loaded), falls back to the first still-visible tab
    // so the dashboard never shows a blank, inactive panel.
    //
    // Also enforces one fixed, non-configurable rule alongside the
    // webmaster-controlled hiddenTabs list: Pending Submissions is never
    // shown to a plain member, full stop - members can't approve/reject
    // anything there anyway (see createSubmissionCard's canReview check),
    // and reviewing what other members have proposed isn't meant to be
    // public to members. This is UI-only, matching how Account Management/
    // Website Management are already handled - the data itself stays
    // readable via GET /api/pending-submissions (member-visible Statistics
    // cards like Top Contributors and the Submission Funnel depend on
    // that), only the tab is gated.
    function applyHiddenTabs(hiddenTabs) {
      const hiddenSet = new Set(hiddenTabs || []);
      const currentRole = FCSRole.get();
      let activeTabIsHidden = false;

      // Cave Profile has no tab of its own: hiding it hides the ways in
      // (Full Profile buttons in the Cave Database and map popups, cave-name links) from
      // everyone but webmasters
      const profileHidden = hiddenSet.has('cave-profile') && FCSRole.get() !== 'webmaster';
      document.body.classList.toggle('cave-profile-hidden', profileHidden);
      window.__caveProfileHidden = profileHidden;
      if (profileHidden && document.getElementById('cave-profile') && document.getElementById('cave-profile').classList.contains('active')) {
        const back = document.querySelector('.tab[data-tab="cave-database"]');
        if (back) back.click();
      }

      // Webmasters always keep every tab (so they can work on a hidden one);
      // a hidden tab just carries a "hidden" marker for them
      const isWebmaster = FCSRole.get() === 'webmaster';
      document.querySelectorAll('.tab[data-tab]').forEach(tabEl => {
        const tabId = tabEl.getAttribute('data-tab');
        if (!HIDEABLE_TAB_DEFS.some(def => def.id === tabId)) return; // not a hideable tab (e.g. account/website management)
        const hiddenByWebmaster = hiddenSet.has(tabId);
        const hide = (hiddenByWebmaster && !isWebmaster) || (tabId === 'pending-submissions' && currentRole === 'member');
        tabEl.style.display = hide ? 'none' : '';
        let marker = tabEl.querySelector('.tab-hidden-marker');
        if (hiddenByWebmaster && isWebmaster) {
          if (!marker) {
            marker = document.createElement('span');
            marker.className = 'tab-hidden-marker';
            marker.textContent = 'hidden';
            marker.title = 'Hidden from members and admins (Website Management > Tab Visibility)';
            marker.style.cssText = 'margin-left: 6px; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; padding: 1px 6px; border-radius: 999px; background: #fdf0dc; color: #9a5b00; vertical-align: middle;';
            tabEl.appendChild(marker);
          }
        } else if (marker) {
          marker.remove();
        }
        if (hide && tabEl.classList.contains('active')) activeTabIsHidden = true;
      });

      if (activeTabIsHidden) {
        const fallback = Array.from(document.querySelectorAll('.tab[data-tab]'))
          .find(tabEl => tabEl.style.display !== 'none');
        if (fallback) fallback.click();
      }
    }

    // Populates the Website Management tab's controls from the current
    // server-side settings. Called when the tab is opened.
    // Full config, including the login lockout policy - deliberately not
    // part of the public GET /api/site-status (see server.js), so this tab
    // uses the webmaster-only GET /api/site-config to populate itself.
    async function fetchFullSiteConfig() {
      try {
        const response = await fetch('/api/site-config');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
      } catch (error) {
        console.error('Error loading full site config:', error);
        return null;
      }
    }

    // Converts a server ISO datetime string to the local "YYYY-MM-DDTHH:MM"
    // format an <input type="datetime-local"> needs. The reverse direction
    // (saveScheduledMaintenance()) just uses `new Date(inputValue)`, which
    // JS already interprets as local time, so .toISOString() from there
    // does the correct local-to-UTC conversion with no extra work.
    function isoToDatetimeLocal(isoString) {
      if (!isoString) return '';
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return '';
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function renderScheduledMaintenanceStatus(status) {
      const el = document.getElementById('maintenance-schedule-current');
      if (!el) return;
      if (status.scheduledMaintenanceStart && status.scheduledMaintenanceEnd) {
        const start = new Date(status.scheduledMaintenanceStart).toLocaleString();
        const end = new Date(status.scheduledMaintenanceEnd).toLocaleString();
        el.textContent = (status.maintenanceActive ? 'Active now - ' : 'Scheduled - ') + `${start} to ${end}`;
      } else {
        el.textContent = 'No schedule set.';
      }
    }

    // Website Management > Data Downloads (GET /api/download-log): who took
    // what, and an Export ID lookup for a file found where it shouldn't be
    async function loadDownloadLog() {
      const status = document.getElementById('downloads-status');
      const list = document.getElementById('downloads-list');
      const summaryBox = document.getElementById('downloads-summary');
      if (!list) return;
      const q = (document.getElementById('downloads-search') || {}).value || '';
      const kind = (document.getElementById('downloads-kind') || {}).value || '';
      if (status) status.textContent = 'Loading…';
      try {
        const response = await fetch('/api/download-log?' + new URLSearchParams({ q: q.trim(), kind }));
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load the download log');
        const kindLabel = (k) => k === 'database' ? 'Cave database' : k === 'map file' ? 'Map file' : k === 'backup' ? 'Backup'
          : k.startsWith('export-') ? (data.kinds[k.slice(7)] || 'Export') : k;
        const shown = data.total > data.entries.length ? ` (newest ${data.entries.length} shown)` : '';
        if (status) status.textContent = q.trim()
          ? `${data.total} match${data.total === 1 ? '' : 'es'} for "${q.trim()}"${shown}`
          : `${data.total} recorded${shown}`;
        if (summaryBox) {
          summaryBox.innerHTML = q.trim() || !data.summary.length ? '' :
            `<details style="margin-bottom: 8px;"><summary style="cursor: pointer;">Per account, last 30 days</summary>
              <table class="user-table" style="margin-top: 6px;"><thead><tr><th>Account</th><th>Database</th><th>Exports</th><th>Map files</th><th>Backups</th><th>IP addresses</th><th>Last</th></tr></thead><tbody>
              ${data.summary.map((u) => `<tr><td>${escapeStatsHtml(u.username || '(none)')}</td><td>${Number(u.database)}</td><td>${Number(u.exports)}</td><td>${Number(u.mapFiles)}</td><td>${Number(u.backups)}</td><td>${Number(u.ips)}</td><td>${escapeStatsHtml(new Date(u.last).toLocaleString())}</td></tr>`).join('')}
              </tbody></table></details>`;
        }
        list.innerHTML = !data.entries.length ? '<p style="margin: 0;">Nothing recorded.</p>' :
          `<table class="user-table"><thead><tr><th>When</th><th>Account</th><th>What</th><th>Export ID</th><th>Detail</th><th>IP address</th></tr></thead><tbody>
          ${data.entries.map((e) => `<tr>
            <td>${escapeStatsHtml(new Date(e.at).toLocaleString())}</td>
            <td>${escapeStatsHtml(e.username || '(none)')}${e.role && e.role !== 'member' ? ` <small>(${escapeStatsHtml(e.role)})</small>` : ''}</td>
            <td>${escapeStatsHtml(kindLabel(e.kind))}</td>
            <td><code>${escapeStatsHtml(e.exportId || '')}</code></td>
            <td>${escapeStatsHtml([e.caves != null ? `${e.caves} cave${e.caves === 1 ? '' : 's'}` : '', e.caveId || '', e.file || ''].filter(Boolean).join(' · '))}</td>
            <td style="font-size: 0.9em;">${escapeStatsHtml(e.ip || '')}</td>
          </tr>`).join('')}
          </tbody></table>`;
      } catch (err) {
        if (status) status.textContent = err.message;
      }
    }
    window.loadDownloadLog = loadDownloadLog;

    // Website Management > Staff Activity (GET /api/staff-activity)
    async function loadStaffActivity() {
      const status = document.getElementById('staff-activity-status');
      const list = document.getElementById('staff-activity-list');
      if (!list) return;
      const q = ((document.getElementById('staff-activity-search') || {}).value || '').trim();
      if (status) status.textContent = 'Loading…';
      try {
        const response = await fetch('/api/staff-activity?' + new URLSearchParams({ q }));
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load staff activity');
        const shown = data.total > data.entries.length ? ` (newest ${data.entries.length} shown)` : '';
        if (status) status.textContent = (q ? `${data.total} match${data.total === 1 ? '' : 'es'}` : `${data.total} recorded`) + shown;
        const describe = (d) => Object.entries(d || {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ');
        list.innerHTML = !data.entries.length ? '<p style="margin: 0;">Nothing recorded.</p>' :
          `<table class="user-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th><th>IP address</th></tr></thead><tbody>
          ${data.entries.map((e) => `<tr>
            <td>${escapeStatsHtml(new Date(e.at).toLocaleString())}</td>
            <td>${escapeStatsHtml(e.username)} <small>(${escapeStatsHtml(e.role)})</small></td>
            <td><code>${escapeStatsHtml(e.method + ' ' + e.path)}</code></td>
            <td style="font-size: 0.9em; overflow-wrap: anywhere;">${escapeStatsHtml(describe(e.detail))}</td>
            <td style="font-size: 0.9em;">${escapeStatsHtml(e.ip || '')}</td>
          </tr>`).join('')}
          </tbody></table>`;
      } catch (err) {
        if (status) status.textContent = err.message;
      }
    }
    window.loadStaffActivity = loadStaffActivity;

    async function loadWebsiteManagementSettings() {
      await loadSiteStatus(); // keeps the top banner itself in sync too
      loadDownloadLog();
      loadStaffActivity();
      const status = await fetchFullSiteConfig();
      if (!status) return;

      const maintenanceToggle = document.getElementById('maintenance-mode-toggle');
      const maintenanceMessageInput = document.getElementById('maintenance-message-input');
      if (maintenanceToggle) maintenanceToggle.checked = !!status.maintenanceMode;
      if (maintenanceMessageInput) maintenanceMessageInput.value = status.maintenanceMessage || '';

      const scheduleStartInput = document.getElementById('maintenance-schedule-start');
      const scheduleEndInput = document.getElementById('maintenance-schedule-end');
      if (scheduleStartInput) scheduleStartInput.value = isoToDatetimeLocal(status.scheduledMaintenanceStart);
      if (scheduleEndInput) scheduleEndInput.value = isoToDatetimeLocal(status.scheduledMaintenanceEnd);
      renderScheduledMaintenanceStatus(status);

      const bannerToggle = document.getElementById('banner-enabled-toggle');
      const bannerMessageInput = document.getElementById('banner-message-input');
      if (bannerToggle) bannerToggle.checked = !!status.bannerEnabled;
      if (bannerMessageInput) bannerMessageInput.value = status.bannerMessage || '';
      document.querySelectorAll('input[name="banner-color"]').forEach(radio => {
        radio.checked = (radio.value === (status.bannerColor || 'yellow'));
      });

      const readOnlyToggle = document.getElementById('readonly-mode-toggle');
      const readOnlyMessageInput = document.getElementById('readonly-message-input');
      if (readOnlyToggle) readOnlyToggle.checked = !!status.readOnlyMode;
      if (readOnlyMessageInput) readOnlyMessageInput.value = status.readOnlyMessage || '';

      const donateToggle = document.getElementById('donate-hidden-toggle');
      if (donateToggle) donateToggle.checked = !!status.donateHidden;
      const paypalInput = document.getElementById('paypal-account-input');
      if (paypalInput && typeof status.paypalAccount === 'string') paypalInput.value = status.paypalAccount;
      renderPaypalPreview(status);

      const largeFilesToggle = document.getElementById('large-files-disabled-toggle');
      const largeFilesMessageInput = document.getElementById('large-files-message-input');
      if (largeFilesToggle) largeFilesToggle.checked = !!status.disableLargeFiles;
      if (largeFilesMessageInput) largeFilesMessageInput.value = status.disableLargeFilesMessage || '';

      const lockoutThresholdInput = document.getElementById('login-lockout-threshold-input');
      const lockoutMinutesInput = document.getElementById('login-lockout-minutes-input');
      if (lockoutThresholdInput) lockoutThresholdInput.value = status.loginLockoutThreshold ?? 6;
      if (lockoutMinutesInput) lockoutMinutesInput.value = status.loginLockoutMinutes ?? 15;
      const autoRestrictEnabledInput = document.getElementById('auto-restrict-enabled-input');
      const autoRestrictMinutesInput = document.getElementById('auto-restrict-minutes-input');
      if (autoRestrictEnabledInput) autoRestrictEnabledInput.checked = status.autoRestrictEnabled !== false;
      const savedRestrictMinutes = status.autoRestrictMinutes ?? 0;
      if (autoRestrictMinutesInput) autoRestrictMinutesInput.value = savedRestrictMinutes > 0 ? savedRestrictMinutes : 60;
      const indefiniteInput = document.getElementById('auto-restrict-indefinite-input');
      const timedInput = document.getElementById('auto-restrict-timed-input');
      if (indefiniteInput) indefiniteInput.checked = savedRestrictMinutes === 0;
      if (timedInput) timedInput.checked = savedRestrictMinutes > 0;

      renderTabVisibilityList(status.hiddenTabs || []);
      renderMapToolVisibilityList(status.hiddenMapTools || []);

      renderBannerPreview(status);
      loadUsageSnapshot();
    }

    async function saveScheduledMaintenance() {
      const statusEl = document.getElementById('maintenance-schedule-status');
      const startVal = document.getElementById('maintenance-schedule-start').value;
      const endVal = document.getElementById('maintenance-schedule-end').value;

      if ((startVal && !endVal) || (!startVal && endVal)) {
        if (statusEl) { statusEl.textContent = 'Set both a start and end, or clear both.'; statusEl.style.color = '#b00'; }
        return;
      }

      const scheduledMaintenanceStart = startVal ? new Date(startVal).toISOString() : '';
      const scheduledMaintenanceEnd = endVal ? new Date(endVal).toISOString() : '';

      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scheduledMaintenanceStart, scheduledMaintenanceEnd }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');
        if (statusEl) { statusEl.textContent = 'Saved.'; statusEl.style.color = 'green'; }
        renderScheduledMaintenanceStatus(result);
      } catch (error) {
        console.error('Error saving scheduled maintenance window:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    function clearScheduledMaintenance() {
      document.getElementById('maintenance-schedule-start').value = '';
      document.getElementById('maintenance-schedule-end').value = '';
      saveScheduledMaintenance();
    }

    async function saveReadOnlySettings() {
      const statusEl = document.getElementById('readonly-save-status');
      const readOnlyMode = document.getElementById('readonly-mode-toggle').checked;
      const readOnlyMessage = document.getElementById('readonly-message-input').value;

      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ readOnlyMode, readOnlyMessage }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');
        if (statusEl) {
          statusEl.textContent = readOnlyMode
            ? 'Saved. Members can browse but not submit or edit.'
            : 'Saved. Members can submit and edit normally again.';
          statusEl.style.color = 'green';
        }
      } catch (error) {
        console.error('Error saving read-only settings:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    async function saveDonateSettings() {
      const statusEl = document.getElementById('donate-save-status');
      const donateHidden = document.getElementById('donate-hidden-toggle').checked;
      const paypalAccount = document.getElementById('paypal-account-input').value.trim();
      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ donateHidden, paypalAccount }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');
        applyDonateVisibility(result);
        renderPaypalPreview(result);
        document.getElementById('paypal-account-input').value = result.paypalAccount || paypalAccount;
        if (statusEl) {
          statusEl.textContent = 'Saved. Donations and dues now go to ' + (result.paypalAccount || paypalAccount) +
            (donateHidden ? ', and the Donate button is hidden.' : '.');
          statusEl.style.color = 'green';
        }
      } catch (error) {
        console.error('Error saving the Donate setting:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    async function saveLargeFilesSettings() {
      const statusEl = document.getElementById('large-files-save-status');
      const disableLargeFiles = document.getElementById('large-files-disabled-toggle').checked;
      const disableLargeFilesMessage = document.getElementById('large-files-message-input').value;

      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ disableLargeFiles, disableLargeFilesMessage }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');
        if (statusEl) {
          statusEl.textContent = disableLargeFiles
            ? 'Saved. Photo and map uploads/downloads are now blocked for everyone.'
            : 'Saved. Photo and map uploads/downloads work normally again.';
          statusEl.style.color = 'green';
        }
      } catch (error) {
        console.error('Error saving large file settings:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    async function saveLoginLockoutSettings() {
      const statusEl = document.getElementById('login-lockout-save-status');
      const loginLockoutThreshold = parseInt(document.getElementById('login-lockout-threshold-input').value, 10);
      const loginLockoutMinutes = parseInt(document.getElementById('login-lockout-minutes-input').value, 10);

      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            loginLockoutThreshold,
            loginLockoutMinutes,
            autoRestrictEnabled: document.getElementById('auto-restrict-enabled-input').checked,
            autoRestrictMinutes: document.getElementById('auto-restrict-indefinite-input').checked
              ? 0
              : parseInt(document.getElementById('auto-restrict-minutes-input').value, 10),
          }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');
        if (statusEl) { statusEl.textContent = 'Saved.'; statusEl.style.color = 'green'; }
      } catch (error) {
        console.error('Error saving login lockout settings:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    // Fetched (with the session token in a header, never in the URL - this
    // file holds every account record) and then handed to the browser as a
    // download.
    const BACKUP_TYPE_LABELS = { automatic: 'Daily (automatic)', manual: 'Manual', 'before-restore': 'Before a restore', 'before-delete': 'Before a cave deletion', upload: 'Uploaded' };
    let backupData = null;

    function formatBytes(n) {
      return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
    }

    async function loadBackups() {
      const statusEl = document.getElementById('backup-status');
      const listEl = document.getElementById('backup-list');
      if (!statusEl) return;
      try {
        const response = await fetch('/api/snapshots');
        if (!response.ok) throw new Error('Could not load backups');
        backupData = await response.json();
        const last = backupData.lastAutomaticAt ? new Date(backupData.lastAutomaticAt) : null;
        const hours = last ? (Date.now() - last.getTime()) / 3600000 : Infinity;
        statusEl.className = 'bk-status' + (hours > 36 ? ' warn' : '');
        statusEl.textContent = last
          ? `${hours > 36 ? 'Warning: the last' : 'Last'} daily backup: ${last.toLocaleString()}. ${backupData.snapshots.length} backups kept (${formatBytes(backupData.totalSize)}).`
          : 'No daily backup yet - the first is made within an hour of the server starting. Use "Back Up Now" to make one straight away.';
        const c = backupData.current;
        listEl.innerHTML = `<tr style="background: #f9fbf9;"><td><strong>Now (live site)</strong></td><td colspan="2"></td><td class="num">${c.accounts}</td><td class="num">${c.caves}</td><td class="num">${c.narratives}</td><td class="num">${c.submissions}</td><td colspan="2"></td></tr>` +
          backupData.snapshots.map((m, i) => {
            // Flag counts that dropped a lot since the backup before this one
            const older = backupData.snapshots[i + 1];
            const dropped = (k) => older && (older.counts[k] - m.counts[k]) >= 5 && m.counts[k] <= older.counts[k] * 0.9;
            const cell = (k) => `<td class="num${dropped(k) ? ' bk-lower' : ''}">${m.counts[k]}</td>`;
            const anyDrop = ['accounts', 'caves', 'narratives', 'submissions'].some(dropped);
            return `<tr>
            <td>${escapeStatsHtml(new Date(m.createdAt).toLocaleString())}</td>
            <td>${escapeStatsHtml(BACKUP_TYPE_LABELS[m.reason] || m.reason)}${anyDrop ? '<div class="bk-lower" style="font-size: 0.85em;">⚠ Much less data than the backup before</div>' : ''}</td>
            <td>${escapeStatsHtml(m.by || '')}</td>
            ${cell('accounts')}${cell('caves')}${cell('narratives')}${cell('submissions')}
            <td class="num">${formatBytes(m.size || 0)}</td>
            <td class="bk-row-actions"><button type="button" class="btn-success" data-click="downloadBackupById(${escapeStatsHtml(JSON.stringify(m.id))})">Download</button><button type="button" class="btn-danger" data-click="showRestorePanel(${escapeStatsHtml(JSON.stringify(m.id))})">Restore</button></td>
          </tr>`;
          }).join('');
      } catch (error) {
        statusEl.className = 'bk-status warn';
        statusEl.textContent = error.message;
      }
    }

    async function createBackupNow() {
      const statusEl = document.getElementById('backup-action-status');
      statusEl.textContent = 'Backing up...';
      try {
        const response = await fetch('/api/snapshots', { method: 'POST' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Backup failed');
        statusEl.textContent = 'Backed up.';
        loadBackups();
      } catch (error) {
        statusEl.textContent = 'Error: ' + error.message;
      }
    }

    async function saveResponseAsFile(response, fallbackName) {
      const blob = await response.blob();
      const match = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = match ? match[1] : fallbackName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }

    // A downloaded backup is encrypted with a passphrase chosen here (the
    // server never keeps it): ask for it twice, so a typo doesn't lock the file
    function askBackupPassphrase() {
      return new Promise((resolve) => {
        const dlg = document.createElement('dialog');
        dlg.style.cssText = 'margin: auto; max-width: 420px; width: calc(100% - 32px); border: 1px solid #ccd5dd; border-radius: 8px; padding: 18px; box-shadow: 0 8px 30px rgba(0,0,0,.25);';
        dlg.innerHTML = `<form style="display: grid; gap: 10px; margin: 0;">
          <strong>Protect this backup with a passphrase</strong>
          <span style="font-size: 0.9em; color: #555;">The file holds every account and all the cave data, so it's encrypted. You'll need this passphrase to restore it - <strong>it can't be recovered if you forget it</strong>. Use at least 12 characters, and keep it somewhere safe, apart from the file (a password manager).</span>
          <input type="password" id="bk-pass-1" placeholder="Passphrase" autocomplete="new-password" minlength="12" required style="padding: 8px;">
          <input type="password" id="bk-pass-2" placeholder="Type it again" autocomplete="new-password" required style="padding: 8px;">
          <span id="bk-pass-msg" style="color: #b3261e; font-size: 0.9em;"></span>
          <div style="display: flex; gap: 8px; justify-content: flex-end;">
            <button type="button" id="bk-pass-cancel">Cancel</button>
            <button type="submit" class="btn-success">Download</button>
          </div></form>`;
        document.body.appendChild(dlg);
        const done = (v) => { if (dlg.open) dlg.close(); dlg.remove(); resolve(v); };
        dlg.querySelector('#bk-pass-cancel').addEventListener('click', () => done(null));
        dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
        dlg.querySelector('form').addEventListener('submit', (e) => {
          e.preventDefault();
          const a = dlg.querySelector('#bk-pass-1').value, b = dlg.querySelector('#bk-pass-2').value;
          const msg = dlg.querySelector('#bk-pass-msg');
          if (a.length < 12) { msg.textContent = 'Use at least 12 characters.'; return; }
          if (a !== b) { msg.textContent = "The two don't match."; return; }
          done(a);
        });
        dlg.showModal();
        dlg.querySelector('#bk-pass-1').focus();
      });
    }

    async function downloadEncryptedBackup(url, fallbackName) {
      const passphrase = await askBackupPassphrase();
      if (!passphrase) return;
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passphrase }) });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `HTTP ${response.status}`);
      }
      await saveResponseAsFile(response, fallbackName);
    }

    async function downloadBackupById(id) {
      try {
        await downloadEncryptedBackup(`/api/snapshots/${encodeURIComponent(id)}/download`, 'fcks-backup.fcsbackup');
      } catch (error) {
        alert('Could not download the backup: ' + error.message);
      }
    }

    function showRestorePanel(id) {
      const panel = document.getElementById('backup-restore-panel');
      const m = backupData && backupData.snapshots.find(x => x.id === id);
      if (!m) return;
      const c = backupData.current;
      const row = (label, now, then) => `<tr><td>${label}</td><td class="num">${now}</td><td class="num${then < now ? ' bk-lower' : ''}">${then}</td></tr>`;
      panel.innerHTML = `
        <strong>Restore the backup from ${escapeStatsHtml(new Date(m.createdAt).toLocaleString())}?</strong>
        <p style="margin: 6px 0;">The site's data goes back to exactly how it was then. Anything added or changed since will be undone (it's saved as a "Before a restore" backup first, so you can switch back). Everyone, including you, is signed out.</p>
        <table style="max-width: 420px; margin-bottom: 8px;"><thead><tr><th></th><th class="num">Now</th><th class="num">In this backup</th></tr></thead><tbody>
          ${row('Accounts', c.accounts, m.counts.accounts)}${row('Caves', c.caves, m.counts.caves)}${row('Narratives', c.narratives, m.counts.narratives)}${row('Submissions', c.submissions, m.counts.submissions)}
        </tbody></table>
        <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
          <input type="password" id="backup-restore-password" placeholder="Your password" autocomplete="current-password" style="padding: 6px;">
          <button type="button" class="btn-danger" id="backup-restore-confirm">Restore This Backup</button>
          <button type="button" class="btn-warning" data-click="hideElement('backup-restore-panel')">Cancel</button>
        </div>
        <div id="backup-restore-status" style="margin-top: 6px;"></div>`;
      panel.hidden = false;
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      document.getElementById('backup-restore-confirm').onclick = async () => {
        const status = document.getElementById('backup-restore-status');
        status.textContent = 'Restoring...';
        try {
          const response = await fetch(`/api/snapshots/${encodeURIComponent(id)}/restore`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: document.getElementById('backup-restore-password').value }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || 'Restore failed');
          finishRestore(status);
        } catch (error) {
          status.style.color = '#b3261e';
          status.textContent = error.message;
        }
      };
    }

    function finishRestore(statusEl) {
      statusEl.style.color = '#1f5d27';
      statusEl.textContent = 'Restored. Everyone has been signed out; taking you to the login page...';
      try { ['sessionToken', 'assetToken', 'role'].forEach(k => sessionStorage.removeItem(k)); localStorage.removeItem('role'); } catch (e) { /* storage blocked */ }
      setTimeout(() => { window.location.href = '/portal'; }, 2500);
    }

    async function restoreBackupFromFile() {
      const status = document.getElementById('backup-upload-status');
      const file = document.getElementById('backup-upload-file').files[0];
      if (!file) { status.textContent = 'Choose a backup file first.'; return; }
      const form = new FormData();
      form.append('password', document.getElementById('backup-upload-password').value);
      const passphrase = (document.getElementById('backup-upload-passphrase') || {}).value || '';
      if (passphrase) form.append('passphrase', passphrase);
      form.append('backup', file);
      status.style.color = '';
      status.textContent = 'Checking and restoring...';
      try {
        const response = await fetch('/api/snapshots/restore-upload', { method: 'POST', body: form });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Restore failed');
        if (!result.narrativesIncluded) alert('Restored. That older backup file had no narratives in it, so the narratives were left as they are.');
        finishRestore(status);
      } catch (error) {
        status.style.color = '#b3261e';
        status.textContent = error.message;
      }
    }

    async function downloadBackupNow() {
      try {
        await downloadEncryptedBackup('/api/backup-now', 'fcks-backup.fcsbackup');
      } catch (error) {
        console.error('Backup download failed:', error);
        alert('Could not download the backup: ' + error.message);
      }
    }

    // Pulls from GET /api/users (already webmaster-only) and aggregates
    // client-side - a current snapshot, not a historical trend, since this
    // app doesn't keep a login history beyond each account's most recent
    // login.
    async function loadUsageSnapshot() {
      const gridEl = document.getElementById('usage-snapshot-grid');
      if (!gridEl) return;
      try {
        const response = await fetch('/api/users');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const users = await response.json();

        const total = users.length;
        const active = users.filter(u => u.isActive).length;
        const byRole = { member: 0, admin: 0, webmaster: 0 };
        users.forEach(u => { if (byRole[u.role] !== undefined) byRole[u.role]++; });
        const twoFactorOn = users.filter(u => u.twoFactorEnabled).length;

        const now = Date.now();
        const DAY_MS = 24 * 60 * 60 * 1000;
        const loggedInLast24h = users.filter(u => u.lastLogin && (now - new Date(u.lastLogin).getTime()) < DAY_MS).length;
        const loggedInLast7d = users.filter(u => u.lastLogin && (now - new Date(u.lastLogin).getTime()) < 7 * DAY_MS).length;
        const neverLoggedIn = users.filter(u => !u.lastLogin).length;

        // Every count keeps the accounts behind it, so selecting it can list them
        const groups = {
          total: { title: 'All accounts', users },
          active: { title: 'Active accounts', users: users.filter(u => u.isActive) },
          inactive: { title: 'Inactive accounts (disabled or awaiting approval)', users: users.filter(u => !u.isActive) },
          member: { title: 'Members', users: users.filter(u => u.role === 'member') },
          admin: { title: 'Admins', users: users.filter(u => u.role === 'admin') },
          webmaster: { title: 'Webmasters', users: users.filter(u => u.role === 'webmaster') },
          twofactor: { title: 'Accounts with 2FA turned on', users: users.filter(u => u.twoFactorEnabled) },
          day: { title: 'Logged in during the last 24 hours', users: users.filter(u => u.lastLogin && (now - new Date(u.lastLogin).getTime()) < DAY_MS) },
          week: { title: 'Logged in during the last 7 days', users: users.filter(u => u.lastLogin && (now - new Date(u.lastLogin).getTime()) < 7 * DAY_MS) },
          never: { title: 'Never logged in', users: users.filter(u => !u.lastLogin) },
        };
        window.__usageSnapshotGroups = groups;

        const stat = (label, key, value) => `
          <div class="stats-card us-card" role="button" tabindex="0" data-us-group="${key}" aria-label="${escapeStatsHtml(label)}: ${value}. Show these accounts">
            <div class="stats-card-body">
              <div class="stat-item"><span class="stat-label">${label}:</span><span class="stat-value">${value}</span></div>
            </div>
          </div>`;
        const pick = (key, value, label) =>
          `<button type="button" class="us-pick" data-us-group="${key}" aria-label="${label}: ${value}. Show these accounts">${value}</button>`;

        gridEl.innerHTML = [
          stat('Total Accounts', 'total', total),
          stat('Active', 'active', active),
          stat('Inactive', 'inactive', total - active),
          `<div class="stats-card">
            <div class="stats-card-body">
              <div class="stat-item"><span class="stat-label">Members / Admins / Webmasters:</span><span class="stat-value">${pick('member', byRole.member, 'Members')} / ${pick('admin', byRole.admin, 'Admins')} / ${pick('webmaster', byRole.webmaster, 'Webmasters')}</span></div>
            </div>
          </div>`,
          stat('2FA Enabled', 'twofactor', twoFactorOn),
          stat('Logged In (last 24h)', 'day', loggedInLast24h),
          stat('Logged In (last 7 days)', 'week', loggedInLast7d),
          stat('Never Logged In', 'never', neverLoggedIn),
        ].join('');

        if (!gridEl.dataset.usWired) {
          gridEl.dataset.usWired = '1';
          const choose = (target) => {
            const el = target.closest('[data-us-group]');
            if (el) showUsageSnapshotGroup(el.dataset.usGroup, el);
          };
          gridEl.addEventListener('click', (e) => choose(e.target));
          gridEl.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.us-card')) { e.preventDefault(); choose(e.target); }
          });
        }
        // Keep an open list current after a refresh
        const open = document.getElementById('usage-snapshot-detail');
        if (open && !open.hidden && open.dataset.group) {
          const el = gridEl.querySelector(`[data-us-group="${open.dataset.group}"]`);
          open.dataset.group = '';
          if (el) showUsageSnapshotGroup(el.dataset.usGroup, el);
        }
      } catch (error) {
        console.error('Error loading usage snapshot:', error);
        gridEl.textContent = 'Unable to load usage snapshot.';
      }
    }

    // Lists the accounts behind one Usage Snapshot number (selecting the
    // same number again closes the list)
    function showUsageSnapshotGroup(key, el) {
      const detail = document.getElementById('usage-snapshot-detail');
      const group = (window.__usageSnapshotGroups || {})[key];
      if (!detail || !group) return;
      document.querySelectorAll('#usage-snapshot-grid .us-selected').forEach(x => x.classList.remove('us-selected'));
      if (!detail.hidden && detail.dataset.group === key) {
        detail.hidden = true;
        detail.dataset.group = '';
        return;
      }
      el.classList.add('us-selected');
      detail.dataset.group = key;
      detail.hidden = false;
      const when = (iso) => iso ? new Date(iso).toLocaleString() : 'Never';
      const statusText = (u) => u.isActive ? 'Active' : (u.status === 'pending' ? 'Awaiting approval' : 'Inactive');
      const rows = group.users.slice().sort((a, b) => String(a.username).localeCompare(String(b.username)))
        .map(u => `<tr>
            <td>${escapeStatsHtml(u.username)}</td>
            <td>${escapeStatsHtml(u.fullName || [u.firstName, u.lastName].filter(Boolean).join(' '))}</td>
            <td>${escapeStatsHtml(u.role)}</td>
            <td>${escapeStatsHtml(statusText(u))}</td>
            <td>${escapeStatsHtml(when(u.lastLogin))}</td>
          </tr>`).join('');
      detail.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 6px;">
          <strong>${escapeStatsHtml(group.title)} (${group.users.length})</strong>
          <button type="button" class="btn-warning" style="padding: 4px 10px;" data-click="showUsageSnapshotGroup(${escapeStatsHtml(JSON.stringify(key))})">Close</button>
        </div>
        ${group.users.length
          ? `<div style="overflow-x: auto;"><table><thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Status</th><th>Last login</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : '<p style="margin: 0; color: #777;">No accounts.</p>'}`;
    }

    // Calls GET /api/diagnostics/storage-paths and prints the result as
    // readable plain text - the whole point is to compare these paths and
    // file names against what's visible in Plesk's File Manager, so raw
    // JSON with real line breaks is more useful here than a styled table.
    async function loadStoragePathDiagnostics() {
      const outputEl = document.getElementById('storage-path-diagnostics-output');
      if (!outputEl) return;
      outputEl.textContent = 'Checking...';

      try {
        const response = await fetch('/api/diagnostics/storage-paths');
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);

        const lines = [];
        lines.push(`App root (__dirname): ${result.appRoot}`);
        lines.push(`Node process working directory: ${result.nodeProcessCwd}`);
        lines.push('');

        Object.entries(result.directories).forEach(([name, info]) => {
          lines.push(`${name}:`);
          lines.push(`  path: ${info.resolvedPath}`);
          lines.push(`  exists: ${info.exists}`);
          if (info.exists) {
            lines.push(`  entry count: ${info.entryCount}`);
            if (info.sampleEntries.length > 0) {
              lines.push(`  entries (first ${info.sampleEntries.length}): ${info.sampleEntries.join(', ')}`);
            }
          }
          lines.push('');
        });

        outputEl.textContent = lines.join('\n');
      } catch (error) {
        console.error('Error loading storage path diagnostics:', error);
        outputEl.textContent = 'Error: ' + error.message;
      }
    }

    // Fetches a URL and parses the body as JSON, but on parse failure shows
    // the raw response text instead of a bare "Unexpected token" error -
    // the only way we previously found that the cave import route was
    // being blocked by Cloudflare before reaching the app was seeing the
    // actual block-page HTML. Diagnostic panels need the same treatment so
    // a block on them is equally diagnosable.
    async function fetchDiagnosticJson(url, options) {
      const response = await fetch(url, options);
      const rawText = await response.text();
      let result;
      try {
        result = JSON.parse(rawText);
      } catch (parseErr) {
        throw new Error(
          `Server returned a non-JSON response (HTTP ${response.status}), likely blocked before reaching the app. ` +
          `Raw response: ${rawText.slice(0, 500)}`
        );
      }
      if (!response.ok) {
        throw new Error(result.error || `HTTP ${response.status}`);
      }
      return result;
    }

    function renderMailConfig(lines, result) {
      lines.push(`SMTP configured: ${result.configured}`);
      if (result.missingEnvVars.length > 0) {
        lines.push(`Missing env vars: ${result.missingEnvVars.join(', ')}`);
      }
      lines.push(`SMTP_HOST: ${result.smtpHost ?? '(not set)'}`);
      lines.push(`SMTP_PORT: ${result.smtpPort ?? '(not set)'}`);
      lines.push(`SMTP_SECURE: ${result.smtpSecure ?? '(not set)'}`);
      lines.push(`SMTP_USER: ${result.smtpUser ?? '(not set)'}`);
      lines.push(`SMTP_FROM (effective): ${result.smtpFrom ?? '(not set)'}`);
      lines.push('');
    }

    // Calls GET /api/diagnostics/test-email - reports what's configured and
    // tests the SMTP connection/login without sending anything.
    async function checkEmailConfig() {
      const outputEl = document.getElementById('email-diagnostics-output');
      if (!outputEl) return;
      outputEl.textContent = 'Checking...';
      try {
        const result = await fetchDiagnosticJson('/api/diagnostics/test-email');

        const lines = [];
        renderMailConfig(lines, result);
        lines.push(`SMTP connection test: ${result.verify.ok ? 'OK' : 'FAILED'}`);
        if (!result.verify.ok) {
          lines.push(`  error: ${result.verify.error}`);
          if (result.verify.code) lines.push(`  code: ${result.verify.code}`);
        }
        outputEl.textContent = lines.join('\n');
      } catch (error) {
        console.error('Error checking email config:', error);
        outputEl.textContent = 'Error: ' + error.message;
      }
    }

    // Calls POST /api/diagnostics/test-email - also sends a real test email
    // to the logged-in webmaster's own account and reports the real result.
    async function sendTestEmail() {
      const outputEl = document.getElementById('email-diagnostics-output');
      if (!outputEl) return;
      outputEl.textContent = 'Sending test email...';
      try {
        const result = await fetchDiagnosticJson('/api/diagnostics/test-email', { method: 'POST' });

        const lines = [];
        renderMailConfig(lines, result);
        lines.push(`Test email to ${result.sendTest.sentTo || '(unknown)'}: ${result.sendTest.ok ? 'SENT' : 'FAILED'}`);
        if (!result.sendTest.ok) {
          lines.push(`  error: ${result.sendTest.error}`);
          if (result.sendTest.code) lines.push(`  code: ${result.sendTest.code}`);
        } else {
          lines.push('  Check your inbox (and spam folder) for it.');
        }
        outputEl.textContent = lines.join('\n');
      } catch (error) {
        console.error('Error sending test email:', error);
        outputEl.textContent = 'Error: ' + error.message;
      }
    }

    function renderBannerPreview(status) {
      const previewEl = document.getElementById('banner-preview');
      if (!previewEl) return;
      if (status && status.bannerEnabled && status.bannerHtml) {
        previewEl.style.cssText = 'padding: 8px 16px; border-radius: 4px; ' + (BANNER_COLOR_STYLES[status.bannerColor] || BANNER_COLOR_STYLES.yellow);
        previewEl.innerHTML = status.bannerHtml;
      } else {
        previewEl.style.cssText = '';
        previewEl.textContent = '(banner is currently off)';
      }
    }

    async function saveMaintenanceSettings() {
      const statusEl = document.getElementById('maintenance-save-status');
      const maintenanceMode = document.getElementById('maintenance-mode-toggle').checked;
      const maintenanceMessage = document.getElementById('maintenance-message-input').value;

      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ maintenanceMode, maintenanceMessage }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');

        if (statusEl) {
          statusEl.textContent = maintenanceMode
            ? 'Saved. The site is now down for maintenance for everyone except admin/webmaster.'
            : 'Saved. The site is back up for everyone.';
          statusEl.style.color = 'green';
        }
        loadSiteStatus();
      } catch (error) {
        console.error('Error saving maintenance settings:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    async function saveBannerSettings() {
      const statusEl = document.getElementById('banner-save-status');
      const bannerEnabled = document.getElementById('banner-enabled-toggle').checked;
      const bannerMessage = document.getElementById('banner-message-input').value;
      const bannerColorInput = document.querySelector('input[name="banner-color"]:checked');
      const bannerColor = bannerColorInput ? bannerColorInput.value : 'yellow';

      try {
        const response = await fetch('/api/site-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bannerEnabled, bannerMessage, bannerColor }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Save failed');

        if (statusEl) { statusEl.textContent = 'Saved.'; statusEl.style.color = 'green'; }
        renderSiteBanner(result);
        renderBannerPreview(result);
      } catch (error) {
        console.error('Error saving banner settings:', error);
        if (statusEl) { statusEl.textContent = 'Error: ' + error.message; statusEl.style.color = '#b00'; }
      }
    }

    // Shows the notification banner immediately on page load, before
    // anyone logs in (or for a visitor who never does) - the banner is a
    // general-audience announcement, not something gated behind login.
    document.addEventListener('DOMContentLoaded', () => { loadSiteStatus(); });

    // "X caves and counting" banner in the header, on every page/tab and
    // even before login - fed by the public GET /api/cave-count, so it
    // always reflects the live database rather than a number someone has
    // to remember to update by hand.
    async function loadCaveCounterBanner() {
      const el = document.getElementById('cave-counter-banner');
      if (!el) return;
      try {
        const response = await fetch('/api/cave-count');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        el.textContent = `${data.count.toLocaleString()} caves and counting`;
      } catch (error) {
        console.error('Failed to load cave count:', error);
      }
    }
    document.addEventListener('DOMContentLoaded', () => { loadCaveCounterBanner(); });

    // Get entry status name from code
    function getEntryStatusName(code) {
      const statusOption = entryStatusOptions.find(option => option.code === code);
      return statusOption ? statusOption.label : 'Unknown';
    }

    // Get entrance type name from code
    function getEntranceTypeName(code) {
      const entranceTypeOptions = [
        {code: "E", label: "Large Horizontal (20'+)"},
        {code: "K", label: "Crawl"},
        {code: "L", label: "Large walk-in"},
        {code: "H", label: "Stoop or Duck Walk"},
        {code: "T", label: "Artificial tunnel"},
        {code: "A", label: "Artificial shaft"},
        {code: "B", label: "Bottleneck/small but bells out"},
        {code: "C", label: "Chimney or Climb"},
        {code: "O", label: "Very wide pit (20'+)"},
        {code: "P", label: "Pit"},
        {code: "S", label: "Tight pit"}
      ];
      
      const typeOption = entranceTypeOptions.find(option => option.code === code);
      return typeOption ? typeOption.label : 'Unknown';
    }

    // Get field indication name from code
    function getFieldIndicationName(code) {
      const fieldIndicationOptions = [
        {code: "B", label: "Bluff or outcrop"},
        {code: "F", label: "Flat ground"},
        {code: "H", label: "Dry hillside"},
        {code: "I", label: "In-flowing stream"},
        {code: "O", label: "Obscure"},
        {code: "Q", label: "Quarry"},
        {code: "S", label: "Sink (dry)"},
        {code: "T", label: "Tree cluster"},
        {code: "W", label: "Wet weather stream"},
        {code: "P", label: "Lake, pond or pool"},
        {code: "X", label: "Spring"}
      ];
      
      const indicationOption = fieldIndicationOptions.find(option => option.code === code);
      return indicationOption ? indicationOption.label : 'Unknown';
    }

    // Format equipment codes
    function formatEquipmentCodes(codes) {
      if (!codes) return 'None';
      
      const equipmentOptions = [
        {code: "B", label: "Boat or flotation"},
        {code: "D", label: "Diving gear"},
        {code: "H", label: "Handline"},
        {code: "K", label: "Kneepads"},
        {code: "L", label: "Ladder"},
        {code: "N", label: "Normal speleo gear"},
        {code: "R", label: "Rope/Climbing Gear"},
        {code: "S", label: "Shovel/dig/blasting"},
        {code: "W", label: "Wetsuit"},
        {code: "X", label: "Other special equipment"}
      ];
      
      const codeArray = codes.split('');
      const equipment = codeArray.map(code => {
        const option = equipmentOptions.find(opt => opt.code === code);
        return option ? `${code} - ${option.label}` : code;
      });
      
      return equipment.join(', ');
    }

    // Get geology name from code
    function getGeologyName(code) {
      const geologyOptions = [
        {code: "HA", label: "Hawthorne Formation"},
        {code: "CH", label: "Chattahoochee Formation"},
        {code: "SU", label: "Suwannee Formation"},
        {code: "MA", label: "Marianna Formation"},
        {code: "CR", label: "Crystal River Formation"},
        {code: "OC", label: "Ocala Limestone"}
      ];
      
      const option = geologyOptions.find(opt => opt.code === code);
      return option ? option.label : code;
    }

    // Load pending submissions for the webmaster review tabs. Real server
    // data now (GET /api/pending-submissions), not the old localStorage demo.
    async function loadSubmissions() {
      const pendingList = document.getElementById('pending-submissions-list');
      if (!pendingList) return;
      // The approval lists are staff-only: a member asking for them would be
      // refused, and repeated refusals count against the account
      if (FCSRole.isAdminOrWebmaster()) {
        if (window.PhotoReviews) window.PhotoReviews.load();
        if (window.MapReviews) window.MapReviews.load();
        if (window.MapPairing) window.MapPairing.loadReviews();
      }
      pendingList.innerHTML = '<p>Loading pending submissions...</p>';

      try {
        const response = await fetch('/api/pending-submissions');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const submissions = await response.json();
        const pendingSubmissions = submissions.filter(sub => sub.status === 'pending');

        pendingList.innerHTML = '';
        if (pendingSubmissions.length === 0) {
          pendingList.innerHTML = '<p>No pending submissions to review.</p>';
          return;
        }
        pendingSubmissions.forEach(submission => {
          pendingList.appendChild(createSubmissionCard(submission));
        });
      } catch (error) {
        console.error('Failed to load pending submissions:', error);
        pendingList.innerHTML = '<p>Could not load pending submissions.</p>';
      }
    }

    // Load approved submissions when the webmaster logs in
    async function loadApprovedSubmissions() {
      const approvedList = document.getElementById('approved-submissions-list');
      if (!approvedList) return;
      approvedList.innerHTML = '<p>Loading approved submissions...</p>';

      try {
        const response = await fetch('/api/approved-submissions');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const approvedSubmissions = await response.json();

        approvedList.innerHTML = '';
        if (approvedSubmissions.length === 0) {
          approvedList.innerHTML = '<p>No approved submissions yet.</p>';
          return;
        }
        approvedSubmissions.forEach(submission => {
          approvedList.appendChild(createSubmissionCard(submission));
        });
      } catch (error) {
        console.error('Failed to load approved submissions:', error);
        approvedList.innerHTML = '<p>Could not load approved submissions.</p>';
      }
    }

    // Every cave field a proposal can change, in the order shown on the
    // review card. The server only ever stores/applies these fields (see
    // sanitizeProposedCave() in server.js), so this list is the whole
    // change - nothing is applied on approval that isn't shown here.
    const SUBMISSION_REVIEW_FIELDS = [
      ['name', 'Name'], ['type', 'Type'], ['state', 'State'], ['county', 'County'],
      ['latitude', 'Latitude'], ['longitude', 'Longitude'], ['locationAccuracy', 'Location Accuracy'],
      ['elevation', 'Elevation'], ['entranceType', 'Entrance Type'], ['fieldIndication', 'Field Indication'],
      ['entryStatus', 'Entry Status'], ['ownerInfo', 'Owner/Entity'], ['website', 'Website'],
      ['overallLength', 'Overall Length'], ['length', 'Horizontal Length'], ['vertical', 'Vertical Extent'], ['waterDepth', 'Water Depth'], ['pitch', 'Deepest Pitch'],
      ['geology', 'Geologic Formation'], ['topoProvince', 'Topographic Province'],
      ['mapType', 'Map Type'], ['mapStatus', 'Map Status'],
      ['equipment', 'Equipment'], ['exploration', 'Exploration'], ['hazards', 'Hazards'],
      ['entrances', 'Entrances'], ['reporterName', 'Reporter'], ['reporterNSS', 'Reporter NSS #'], ['notes', 'Notes']
    ];

    // One field of a cave record (or proposal) as plain display text; ''
    // when it's empty. Always escaped by the caller before it's shown.
    function submissionFieldText(record, field) {
      let value = record[field];
      if (field === 'latitude') value = record.latitude ?? record.lat;
      if (field === 'longitude') value = record.longitude ?? record.lng;
      if (value === undefined || value === null || value === '') return '';
      if (field === 'hazards') {
        const parts = [];
        if (value.badAir) parts.push('Bad Air');
        if (value.unstable) parts.push('Unstable Structure');
        if (value.casualties) parts.push('Known Casualties');
        if (value.histoplasmosis) parts.push('Histoplasmosis');
        if (value.notes) parts.push(`Notes: ${value.notes}`);
        return parts.join('; ');
      }
      if (field === 'entrances') {
        if (!Array.isArray(value) || value.length === 0) return '';
        return value.map((e, i) => {
          const bits = [e.name || `Entrance ${i + 1}`];
          if (e.latitude != null && e.longitude != null) bits.push(`${e.latitude}, ${e.longitude}`);
          ['entranceType', 'fieldIndication', 'entryStatus', 'locationAccuracy'].forEach(k => { if (e[k]) bits.push(`${k}: ${e[k]}`); });
          if (e.elevation !== undefined && e.elevation !== null && e.elevation !== '') bits.push(`elevation: ${e.elevation}`);
          return bits.join(' | ');
        }).join('; ');
      }
      if (Array.isArray(value)) return value.join(', ');
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    }

    // Renders the proposed values for a "new_cave" submission, or a
    // before/after diff for an "edit_cave" one (currentCaveData is filled in
    // server-side by GET /api/pending-submissions / /api/approved-submissions).
    // Every value is escaped: all of it comes from a member's request.
    function proposesNewLocation(submission) {
      const p = submission && submission.proposedData;
      return !!(submission && submission.type === 'edit_cave' && p &&
        ['lat', 'lng', 'latitude', 'longitude'].some(k => p[k] !== undefined && p[k] !== null && p[k] !== ''));
    }

    // Shown on a pending request that would move a cave whose location
    // has already been changed before (server: cave.locationHistory)
    function repeatMoveWarningHtml(submission) {
      const moves = submission.priorLocationChanges;
      if (submission.status !== 'pending' || !proposesNewLocation(submission) || !Array.isArray(moves) || !moves.length) return '';
      const fmt = (c) => c ? `${Number(c.lat).toFixed(6)}, ${Number(c.lng).toFixed(6)}` : '(none)';
      const rows = moves.slice(-5).reverse().map(m => `
        <li>${escapeStatsHtml(new Date(m.at).toLocaleDateString())}: ${escapeStatsHtml(fmt(m.from))} &rarr; ${escapeStatsHtml(fmt(m.to))}
          <span style="color: #6b4b00;">(${escapeStatsHtml(m.via || 'changed')}; asked by ${escapeStatsHtml(m.requestedBy || 'unknown')}, approved by ${escapeStatsHtml(m.approvedBy || 'unknown')})</span></li>`).join('');
      return `
        <div class="repeat-move-warning" role="alert" style="margin: 8px 0; padding: 10px 12px; border: 1px solid #e0a100; border-left: 5px solid #d68910; background: #fff7e0; border-radius: 4px; color: #4a3b12;">
          <strong>&#9888; This cave has already been moved ${moves.length} time${moves.length === 1 ? '' : 's'}.</strong>
          Approving this request will move it again. Check with the people below before approving.
          <ul style="margin: 6px 0 0 18px; padding: 0;">${rows}</ul>
        </div>`;
    }

    function summarizeProposedSubmissionChanges(submission) {
      const proposed = (submission.proposedData && typeof submission.proposedData === 'object') ? submission.proposedData : {};

      if (submission.type === 'new_cave') {
        const record = { ...proposed, county: submission.county || proposed.county, state: submission.state || proposed.state };
        const rows = SUBMISSION_REVIEW_FIELDS
          .map(([field, label]) => [label, submissionFieldText(record, field)])
          .filter(([, text]) => text !== '')
          .map(([label, text]) => `<li><strong>${escapeStatsHtml(label)}:</strong> ${escapeStatsHtml(text)}</li>`);
        return rows.length
          ? `<ul class="submission-diff">${rows.join('')}</ul>`
          : '<p>No details were provided.</p>';
      }

      const current = submission.currentCaveData || {};
      const changes = SUBMISSION_REVIEW_FIELDS
        // Only fields the proposal actually contains are applied on approval
        .filter(([field]) => field in proposed || (field === 'latitude' && 'lat' in proposed) || (field === 'longitude' && 'lng' in proposed))
        .map(([field, label]) => [label, submissionFieldText(current, field), submissionFieldText(proposed, field)])
        .filter(([, before, after]) => before !== after)
        .map(([label, before, after]) => `
          <li>
            <strong>${escapeStatsHtml(label)}:</strong>
            ${escapeStatsHtml(before || '—')} &rarr; ${escapeStatsHtml(after || '—')}
          </li>
        `);

      return changes.length
        ? `<ul class="submission-diff">${changes.join('')}</ul>`
        : '<p>No differences detected.</p>';
    }

    // Create a submission card for the webmaster portal
    function createSubmissionCard(submission) {
      const card = document.createElement('div');
      card.className = 'submission-card';
      card.setAttribute('data-submission-id', submission.submissionId);

      const typeLabel = submission.type === 'new_cave' ? 'New Cave Proposal' : (submission.isMove ? 'Cave Move Request' : 'Cave Edit Proposal');
      const repeatMoveWarning = repeatMoveWarningHtml(submission);
      const caveLabel = submission.caveName || submission.proposedData?.name || submission.caveId;

      // Approve/Reject actually write to the cave database (PATCH
      // /api/pending-submissions/:id is admin/webmaster-only server-side) -
      // only show the buttons to roles that can actually use them.
      const currentRole = FCSRole.get();
      const canReview = currentRole === 'admin' || currentRole === 'webmaster';

      card.innerHTML = `
        <div class="submission-header">
          <h3>${escapeStatsHtml(typeLabel)}: ${escapeStatsHtml(caveLabel)}</h3>
          <span class="status-badge status-${escapeStatsHtml(submission.status)}">${escapeStatsHtml(capitalizeFirstLetter(String(submission.status || "")))}</span>
        </div>
        <div class="submission-meta">
          <p><strong>Submitted by:</strong> ${escapeStatsHtml(submission.submittedBy || 'Unknown')}</p>
          <p><strong>Date:</strong> ${escapeStatsHtml(formatDate(submission.submittedAt))}</p>
          ${submission.editedAt ? `<p><strong>Corrected by the member:</strong> ${escapeStatsHtml(formatDate(submission.editedAt))}</p>` : ''}
          ${submission.type === 'edit_cave' ? `<p><strong>Cave ID:</strong> ${escapeStatsHtml(submission.caveId)}</p>` : ''}
          ${submission.assignedCaveId ? `<p><strong>Assigned Cave ID:</strong> ${escapeStatsHtml(submission.assignedCaveId)}</p>` : ''}
          ${submission.approvedBy ? `<p><strong>Approved by:</strong> ${escapeStatsHtml(submission.approvedBy)} on ${formatDate(submission.approvedDate)}</p>` : ''}
          ${submission.rejectedBy ? `<p><strong>Rejected by:</strong> ${escapeStatsHtml(submission.rejectedBy)} on ${formatDate(submission.rejectedDate)}</p>` : ''}
          ${submission.rejectionReason ? `<p><strong>Reason:</strong> ${escapeStatsHtml(submission.rejectionReason)}</p>` : ''}
        </div>
        ${repeatMoveWarning}
        <div class="submission-content">
          ${summarizeProposedSubmissionChanges(submission)}
        </div>
        <div class="submission-actions">
          ${submission.status === 'pending' && canReview ? `
            <button class="btn-success approve-btn" data-submission-id="${escapeStatsHtml(submission.submissionId)}">Approve</button>
            <button class="btn-danger reject-btn" data-submission-id="${escapeStatsHtml(submission.submissionId)}">Reject</button>
          ` : ''}
        </div>
      `;

      if (submission.status === 'pending' && canReview) {
        card.querySelector('.approve-btn').addEventListener('click', () => {
          approveSubmission(submission.submissionId, submission);
        });
        card.querySelector('.reject-btn').addEventListener('click', () => {
          rejectSubmission(submission.submissionId, submission);
        });
      }

      return card;
    }

    // Approve a submission - the server applies proposedData to the live
    // cave database (PATCH /api/pending-submissions/:id), so this just
    // triggers that, then refreshes everything that reads cave data.
    async function approveSubmission(submissionId, submission) {
      // A cave that has already been moved: make sure the reviewer saw it
      const moves = proposesNewLocation(submission) ? submission.priorLocationChanges : null;
      if (moves && moves.length) {
        const last = moves[moves.length - 1];
        if (!confirm(`Heads up: cave ${submission.caveId} has already been moved ${moves.length} time${moves.length === 1 ? '' : 's'} ` +
          `(most recently on ${new Date(last.at).toLocaleDateString()}, asked by ${last.requestedBy}, approved by ${last.approvedBy}).\n\n` +
          `Approving this will move it again. Continue?`)) return;
      }
      if (!confirm('Approve this submission? This will update the live cave database.')) return;

      try {
        const response = await fetch(`/api/pending-submissions/${encodeURIComponent(submissionId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'approved', revision: submission.revision || 0 })
        });
        const data = await response.json();
        if (!response.ok && data.changedByMember) {
          alert('⚠️ ' + data.error);
          await loadSubmissions();
          return;
        }
        if (!response.ok) throw new Error(data.error || 'Approval failed');

        alert(`Submission approved.${data.submission?.assignedCaveId ? ` Assigned Cave ID: ${data.submission.assignedCaveId}` : ''}`);

        await loadSubmissions();
        await loadApprovedSubmissions();

        if (typeof window.loadCaveDatabaseFromServer === 'function') {
          await window.loadCaveDatabaseFromServer();
        }
        updateCaveDataStore();
        if (document.getElementById('statistics')?.classList.contains('active')) {
          updateStatistics();
        }
      } catch (error) {
        console.error('Failed to approve submission:', error);
        alert(`⚠️ Could not approve submission: ${error.message}`);
      }
    }

    // Reject a submission
    async function rejectSubmission(submissionId, submission) {
      const reason = prompt('Please provide a reason for rejection:');
      if (reason === null) return; // User canceled

      try {
        const response = await fetch(`/api/pending-submissions/${encodeURIComponent(submissionId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'rejected', rejectionReason: reason, revision: (submission && submission.revision) || 0 })
        });
        const data = await response.json();
        if (!response.ok && data.changedByMember) {
          alert('⚠️ ' + data.error);
          await loadSubmissions();
          return;
        }
        if (!response.ok) throw new Error(data.error || 'Rejection failed');

        alert(`Submission has been rejected.`);
        await loadSubmissions();
      } catch (error) {
        console.error('Failed to reject submission:', error);
        alert(`⚠️ Could not reject submission: ${error.message}`);
      }
    }

    // Approved submissions are applied to the cave database on the server
    // (see PATCH /api/pending-submissions/:id), so caveDataStore - already
    // populated from /api/cave-database - already reflects them. This just
    // keeps the "Edit Cave" dropdown in sync with whatever's currently loaded.
    function updateCaveDataStore() {
      if (window.caveDataStore && window.caveDataStore.length > 0) {
        caveDataStore = window.caveDataStore;
      }
      populateEditCaveDropdown();

      // Since every role now lands on the Interactive Map tab immediately
      // after login (before this data has even finished loading - this
      // runs in loadCaveDatabaseFromServer()'s .then()), handleMapTabClick()
      // may already have run once against an empty caveDataStore and found
      // nothing to place. Nothing else re-triggers loadCavesToMap() when
      // the real data arrives after that, so do it here too - cavesLayer
      // only exists once the map has actually been initialized, so this is
      // a no-op before that (e.g. if Leaflet somehow failed to load).
      if (cavesLayer) {
        loadCavesToMap();
      }
    }

    function populateEditCaveDropdown() {
      const select = document.getElementById('edit-cave-select');
      if (!select) {
        console.error("Edit cave select dropdown not found!");
        return;
      }
      
      // Clear the existing options
      select.innerHTML = '<option value="">-- Select a cave --</option>';
      
      // Make sure we have data to display
      if (!caveDataStore || caveDataStore.length === 0) {
        console.log("No cave data available yet for edit dropdown. Will retry later.");
        return;
      }
      
      console.log(`Populating dropdown with ${caveDataStore.length} caves...`);
      
      // Sort caves by ID for easier navigation
      const sortedCaves = [...caveDataStore].sort((a, b) => 
        (a.id || '').localeCompare(b.id || '')
      );
      
      // Add each cave to the dropdown
      sortedCaves.forEach(cave => {
        const option = document.createElement('option');
        option.value = cave.id;
        option.textContent = `${cave.id} – ${cave.name}`;
        select.appendChild(option);
      });
      
      console.log(`Added ${sortedCaves.length} caves to the edit dropdown`);
    }

    // When a cave is selected, fill the form
    document.getElementById('edit-cave-select').addEventListener('change', function () {
      const selectedId = this.value;
      if (!selectedId) {
        // Clear form if no selection
        document.getElementById('edit-cave-form').reset();
        return;
      }
      
      // Find the cave in the database
      const cave = caveDataStore.find(c => c.id === selectedId);
      if (!cave) {
        console.error(`Cave with ID ${selectedId} not found in database`);
        return;
      }
      fillEditCaveForm(cave);
    });

    // Fills the Edit Cave Data form from a cave record (also used to reopen
    // a member's own pending submission for correcting - see My Submissions)
    function fillEditCaveForm(cave) {
      console.log("Loading cave data:", cave);

      // Basic information
      document.getElementById('edit-cave-id').value = cave.id || '';
      document.getElementById('edit-cave-name').value = cave.name || '';

      // County - resolveCaveStateAndCounty falls back to parsing the ID
      // for legacy Florida records missing the field explicitly. No state
      // field to set here (this site only ever hosts Florida data).
      const resolvedStateCounty = resolveCaveStateAndCounty(cave);
      populateCountySelect(document.getElementById('edit-county'), resolvedStateCounty.state || 'FL');
      document.getElementById('edit-county').value = resolvedStateCounty.county || '';

      // Cave type
      if (cave.type) {
        document.getElementById('edit-type').value = 
          (cave.type.toLowerCase().includes('underwater')) ? 'underwater' : 'land';
      } else {
        // Default to land cave if not specified
        document.getElementById('edit-type').value = 'land';
      }

      // Coordinates
      document.getElementById('edit-latitude').value = parseFloat(cave.latitude) || '';
      document.getElementById('edit-longitude').value = parseFloat(cave.longitude) || '';

      // Location Accuracy - with more robust setting
      if (cave.locationAccuracy) {
        const accuracySelect = document.getElementById('edit-location-accuracy');
        accuracySelect.value = cave.locationAccuracy;
        // If direct assignment fails, try finding the correct option
        if (accuracySelect.value !== cave.locationAccuracy) {
          for (let i = 0; i < accuracySelect.options.length; i++) {
            if (accuracySelect.options[i].value === cave.locationAccuracy) {
              accuracySelect.selectedIndex = i;
              break;
            }
          }
        }
      }

      // Entry Status
      if (cave.entryStatus) {
        const statusSelect = document.getElementById('edit-entry-status');
        statusSelect.value = cave.entryStatus;
      }

      // Owner Info - direct assignment
      document.getElementById('edit-owner-info').value = cave.ownerInfo || '';
      document.getElementById('edit-website').value = cave.website || '';

      // Equipment - handle various data formats robustly
      console.log("Equipment data type:", typeof cave.equipment);
      console.log("Equipment value:", cave.equipment);

      // Reset all checkboxes first
      ['B','D','H','K','L','N','R','S','W','X'].forEach(code => {
        const checkbox = document.getElementById(`edit-equipment-${code}`);
        if (checkbox) {
          checkbox.checked = false;
        }
      });

      // Then set based on available data
      if (cave.equipment) {
        if (Array.isArray(cave.equipment)) {
          ['B','D','H','K','L','N','R','S','W','X'].forEach(code => {
            const checkbox = document.getElementById(`edit-equipment-${code}`);
            if (checkbox) {
              checkbox.checked = cave.equipment.includes(code);
            }
          });
          console.log("Array format equipment processed");
        } else if (typeof cave.equipment === 'string') {
          ['B','D','H','K','L','N','R','S','W','X'].forEach(code => {
            const checkbox = document.getElementById(`edit-equipment-${code}`);
            if (checkbox) {
              checkbox.checked = cave.equipment.includes(code);
            }
          });
          console.log("String format equipment processed");
        } else {
          console.log("Unknown equipment format, could not process");
        }
      }


      // Entrance Type
      if (cave.entranceType) {
        setSelectValue('edit-entrance-type', cave.entranceType);
      } else {
        document.getElementById('edit-entrance-type').selectedIndex = 0;
      }

      // Field Indication
      if (cave.fieldIndication) {
        setSelectValue('edit-field-indication', cave.fieldIndication);
      } else {
        document.getElementById('edit-field-indication').selectedIndex = 0;
      }

      // Map Type
      if (cave.mapType) {
        setSelectValue('edit-map-type', cave.mapType);
      } else {
        document.getElementById('edit-map-type').selectedIndex = 0;
      }

      // Map Status
      if (cave.mapStatus) {
        setSelectValue('edit-map-status', cave.mapStatus);
      } else {
        document.getElementById('edit-map-status').selectedIndex = 0;
      }

      // Geological Formation
      if (cave.geology) {
        setSelectValue('edit-geology', cave.geology);
      } else if (cave.geologicFormation) {
        setSelectValue('edit-geology', cave.geologicFormation);
      } else {
        document.getElementById('edit-geology').selectedIndex = 0;
      }

      // Topographic Province
      if (cave.topoProvince) {
        setSelectValue('edit-topo-province', cave.topoProvince);
      } else if (cave.topographicProvince) {
        setSelectValue('edit-topo-province', cave.topographicProvince);
      } else {
        document.getElementById('edit-topo-province').selectedIndex = 0;
      }

      // Owner Info and Notes - check multiple possible property names
      document.getElementById('edit-notes').value = 
        cave.notes || cave.description || cave.narrative || '';
      // Auto-fill reporter fields (if you’ve added these inputs)
      if (document.getElementById('edit-reporter-name')) {
        document.getElementById('edit-reporter-name').value =
          cave.reporterName || '';
      }
      if (document.getElementById('edit-reporter-nss')) {
        document.getElementById('edit-reporter-nss').value =
          cave.reporterNSS || '';
      }
  
      // Dimensions - standardized property loading with fallbacks
      document.getElementById('edit-overall-length').value = cave.overallLength || '';
      document.getElementById('edit-length').value = 
        cave.caveLength || cave.length || '';
        
      document.getElementById('edit-vertical').value = 
        cave.verticalExtent || cave.vertical || cave.depth || '';
        
      document.getElementById('edit-water').value = 
        cave.maxWaterDepth || cave.waterDepth || cave.water || '';
        
      document.getElementById('edit-pitch').value = 
        cave.deepestPitch || cave.pitch || '';

      // Additional Entrances
      // First, check if there are any entrances beyond the main one
      const entranceCount = cave.entrances ? Math.max(0, cave.entrances.length - 1) : 0;
      document.getElementById('edit-num-entrances').value = entranceCount;
      generateAdditionalEntrances(entranceCount);

      // Set the main entrance elevation (if available)
      if (document.getElementById('entrance-elevation-1') && cave.entrances && cave.entrances.length > 0) {
        // Use the first entrance in the array as the main entrance
        document.getElementById('entrance-elevation-1').value = cave.entrances[0].elevation || cave.elevation || '';
      }

      // If there are additional entrances, populate their data
      if (cave.entrances && cave.entrances.length > 1) {
        // Skip the first entrance (index 0) which is the main entrance
        for (let i = 1; i < cave.entrances.length; i++) {
          const entrance = cave.entrances[i];
          const idx = i + 1; // Convert to UI index (main entrance is 1, additional entrances start at 2)
          
          if (document.getElementById(`entrance-name-${idx}`)) {
            document.getElementById(`entrance-name-${idx}`).value = entrance.name || '';
          }
          if (document.getElementById(`entrance-type-${idx}`)) {
            setSelectValue(`entrance-type-${idx}`, entrance.type || entrance.entranceType);
          }
          if (document.getElementById(`entrance-field-indication-${idx}`)) {
            setSelectValue(`entrance-field-indication-${idx}`, entrance.fieldIndication);
          }
          if (document.getElementById(`entrance-entry-status-${idx}`)) {
            setSelectValue(`entrance-entry-status-${idx}`, entrance.entryStatus);
          }
          if (document.getElementById(`entrance-location-accuracy-${idx}`)) {
            setSelectValue(`entrance-location-accuracy-${idx}`, entrance.locationAccuracy);
          }
          if (document.getElementById(`entrance-latitude-${idx}`)) {
            document.getElementById(`entrance-latitude-${idx}`).value = 
              entrance.latitude || entrance.lat || '';
          }
          if (document.getElementById(`entrance-longitude-${idx}`)) {
            document.getElementById(`entrance-longitude-${idx}`).value = 
              entrance.longitude || entrance.lng || '';
          }
          // Auto-fill entrance elevation
          if (document.getElementById(`entrance-elevation-${idx}`)) {
            document.getElementById(`entrance-elevation-${idx}`).value = entrance.elevation || '';
          }
        }
      }

      // Hazardous Conditions - check for different possible formats
      if (cave.hazards) {
        // Using hazards as object
        document.getElementById('hazard-bad-air').checked = !!cave.hazards.badAir;
        document.getElementById('hazard-unstable').checked = !!cave.hazards.unstable;
        document.getElementById('hazard-casualties').checked = !!cave.hazards.casualties;
        document.getElementById('hazard-histoplasmosis').checked = !!cave.hazards.histoplasmosis;
        document.getElementById('hazard-notes').value = cave.hazards.notes || '';
      } else if (cave.hazardousConditions) {
        // Using hazardousConditions string
        const hazardText = String(cave.hazardousConditions).toLowerCase();
        document.getElementById('hazard-bad-air').checked = hazardText.includes('air') || hazardText.includes('oxygen');
        document.getElementById('hazard-unstable').checked = hazardText.includes('unstable') || hazardText.includes('collapse');
        document.getElementById('hazard-casualties').checked = hazardText.includes('casualt') || hazardText.includes('death');
        document.getElementById('hazard-histoplasmosis').checked = hazardText.includes('histo');
        document.getElementById('hazard-notes').value = cave.hazardNotes || '';
      } else {
        // No hazard info
        document.getElementById('hazard-bad-air').checked = false;
        document.getElementById('hazard-unstable').checked = false;
        document.getElementById('hazard-casualties').checked = false;
        document.getElementById('hazard-histoplasmosis').checked = false;
        document.getElementById('hazard-notes').value = '';
      }

      // Exploration checkboxes - handle both array and string formats
      ['B','C','D','E','N','S','T','W'].forEach(code => {
        const checkbox = document.getElementById(`edit-exploration-${code}`);
        if (checkbox) {
          checkbox.checked = false; // Reset first
          
          // Check different possible property names and formats
          if (cave.exploration) {
            if (Array.isArray(cave.exploration)) {
              checkbox.checked = cave.exploration.includes(code);
            } else if (typeof cave.exploration === 'string') {
              checkbox.checked = cave.exploration.includes(code);
            }
          } else if (cave.explorationPossibility) {
            // Try alternate property name
            if (typeof cave.explorationPossibility === 'string') {
              checkbox.checked = cave.explorationPossibility.includes(code);
            } else if (Array.isArray(cave.explorationPossibility)) {
              checkbox.checked = cave.explorationPossibility.includes(code);
            }
          }
        }
      });

      // Make sure form is visible
      const form = document.getElementById('edit-cave-form');
      if (form) {
        form.style.display = 'block';
        form.classList.add('active');
      }
      
      console.log("Form population complete for cave:", cave.id);
    }
    window.fillEditCaveForm = fillEditCaveForm;

    // Helper function to set a select dropdown by value
    function setSelectValue(selectId, value) {
      const select = document.getElementById(selectId);
      if (!select || !value) return;
      
      console.log(`Setting ${selectId} to "${value}"`);
      
      // Try direct setting first
      select.value = value;
      
      // If that didn't work, try case-insensitive match
      if (select.value !== value) {
        for (let i = 0; i < select.options.length; i++) {
          if (select.options[i].value.toLowerCase() === String(value).toLowerCase()) {
            select.selectedIndex = i;
            console.log(`Found case-insensitive match at index ${i}`);
            return;
          }
        }
        console.log(`No exact match found for ${value}. Available options:`, 
                  Array.from(select.options).map(o => o.value));
      }
    }

    // Deliberately not called here: this ran immediately at script-parse
    // time, well before login, always finding an empty caveDataStore and
    // logging "not ready" for no reason - updateCaveDataStore() (called
    // from completeLogin() once there's real data) already populates this
    // dropdown properly.

    // Modify handleMapTabClick to initialize terrain controls
    function handleMapTabClick() {
      console.log("Map tab clicked");
      // Re-check which map tools the webmaster has hidden every time the map
      // is opened, so a change made in Website Management reaches people who
      // were already logged in (not just those who log in afterwards).
      loadSiteStatus().then(status => { if (status) applyHiddenMapTools(status.hiddenMapTools || []); });
      
      // Initialize map if not already done
      if (!map) {
        initializeMap();
        
        // Initialize terrain controls after map is created
        setTimeout(function() {
          initializeTerrainControls();
        }, 500);
      } else {
        // If map exists, invalidate size and ensure terrain controls are initialized
        console.log("Map exists, invalidating size");
        map.invalidateSize();
        
        if (!multiAngleHillshadeLayer || !contourLayer) {
          initializeTerrainControls();
        }
      }
      
      // Make sure a base layer is active
      if (!map.hasLayer(satelliteLayer) && !map.hasLayer(topoLayer) && !map.hasLayer(hillshadeLayer) && !map.hasLayer(osmLayer)) {
        console.log("No base layer active, adding satellite layer");
        satelliteLayer.addTo(map);
        document.getElementById('satellite-basemap').classList.add('active');
      }
      
      // Make sure caves are loaded
      if (cavesLayer && cavesLayer.getLayers().length === 0) {
        console.log("No caves on map, loading caves");
        loadCavesToMap();
      }
    }

    // Browser compatibility fixes
    (function() {
      // Add polyfill for Array.includes if not present (for older browsers)
      if (!Array.prototype.includes) {
        Array.prototype.includes = function(searchElement, fromIndex) {
          if (this == null) {
            throw new TypeError('"this" is null or not defined');
          }
          
          var o = Object(this);
          var len = o.length >>> 0;
          
          if (len === 0) {
            return false;
          }
          
          var n = fromIndex | 0;
          var k = Math.max(n >= 0 ? n : len + n, 0);
          
          function sameValueZero(x, y) {
            return x === y || (typeof x === 'number' && typeof y === 'number' && isNaN(x) && isNaN(y));
          }
          
          while (k < len) {
            if (sameValueZero(o[k], searchElement)) {
              return true;
            }
            k++;
          }
          
          return false;
        };
      }
    })();

    // Test map setup - call this from browser console if needed
    function testMapSetup() {
      console.log("Testing map setup...");
      
      // Check if Leaflet is loaded
      if (typeof L === 'undefined') {
        console.error("Leaflet is not loaded!");
        return false;
      }
      
      // Check map container
      const container = document.getElementById('map-container');
      if (!container) {
        console.error("Map container not found!");
        return false;
      }
      
      // Check if map is initialized
      if (!map) {
        console.log("Map not initialized yet, initializing now...");
        initializeMap();
      } else {
        console.log("Map already initialized");
      }
      
      // Test basemap switching
      console.log("Testing basemap switching...");
      
      // Switch to topo
      console.log("Switching to topo map...");
      switchBasemap('topo');
      
      // Wait 2 seconds, then switch to hillshade
      setTimeout(() => {
        console.log("Switching to hillshade...");
        switchBasemap('hillshade');
        
        // Wait 2 seconds, then switch back to satellite
        setTimeout(() => {
          console.log("Switching back to satellite...");
          switchBasemap('satellite');
          
          console.log("Map test complete");
        }, 2000);
      }, 2000);
      
      return true;
    }

    document.getElementById('edit-cave-form').addEventListener('submit', function(event) {
      event.preventDefault();
      saveEditedCave(); // 👈 This should call your save function
    });

    // You can call this function from the browser console: testMapSetup()

    // Check if Leaflet loaded successfully
    document.addEventListener('DOMContentLoaded', function() {
      setTimeout(function() {
        if (typeof L === 'undefined') {
          console.warn("Leaflet failed to load from primary CDN. Trying alternate source...");
          
          // Remove any existing failed scripts
          const oldScripts = document.querySelectorAll('script[src*="leaflet.min.js"]');
          oldScripts.forEach(script => script.parentNode.removeChild(script));
          
          // Load from alternate CDN
          const leafletScript = document.createElement('script');
          leafletScript.src = "/js/vendor/leaflet-1.9.4/leaflet.js";
          document.head.appendChild(leafletScript);
          
          // Also reload the CSS
          const leafletCSS = document.createElement('link');
          leafletCSS.rel = "stylesheet";
          leafletCSS.href = "/js/vendor/leaflet-1.9.4/leaflet.css";
          document.head.appendChild(leafletCSS);
          
          leafletScript.onload = function() {
            console.log("Leaflet loaded from fallback source");
            // If user is already logged in, initialize map
            if (document.getElementById('dashboard').style.display === 'block') {
              setTimeout(function() {
                if (document.getElementById('map-tab').classList.contains('active')) {
                  initializeMap();
                }
              }, 500);
            }
          };
        }
      }, 1000); // Check after 1 second to give primary CDN time to load
    });
window.addEventListener('error', function(e) {
      // Check if the error is related to loading Leaflet
      if (e.target.src && e.target.src.includes('leaflet')) {
        console.warn("Error loading Leaflet from CDN. Falling back to local copy.");
        
        // Load local copies
        const localLeafletScript = document.createElement('script');
        localLeafletScript.src = "leaflet/leaflet.js"; // Adjust path as needed
        document.head.appendChild(localLeafletScript);
        
        const localLeafletCSS = document.createElement('link');
        localLeafletCSS.rel = "stylesheet";
        localLeafletCSS.href = "leaflet/leaflet.css"; // Adjust path as needed
        document.head.appendChild(localLeafletCSS);
        
        // Prevent the error from showing in console
        e.preventDefault();
      }
    }, true);


    function editCaveFromMap(caveId, { fromMap = false } = {}) {
      console.log(`Opening edit form for cave ${caveId}`);
      
      // Find the cave data
      const cave = caveDataStore.find(c => c.id === caveId);
      if (!cave) {
        alert(`Cave ${caveId} not found`);
        return;
      }
      
      // Remember where the map was, to come back to it after saving
      window.__editReturnToMap = (fromMap && typeof map !== 'undefined' && map)
        ? { caveId, center: map.getCenter(), zoom: map.getZoom() }
        : null;

      // Switch to the edit cave tab
      document.querySelector('[data-tab="edit-cave-tab"]').click();
      
      // Wait a short time for the tab to load
      setTimeout(() => {
        // Set the dropdown value to select this cave
        const editCaveSelect = document.getElementById('edit-cave-select');
        if (editCaveSelect) {
          editCaveSelect.value = caveId;
          
          // Trigger the change event to populate the form
          const changeEvent = new Event('change');
          window.__editOpeningFromMap = true;
          editCaveSelect.dispatchEvent(changeEvent);
          window.__editOpeningFromMap = false;
          
          // Make sure the form is visible
          const form = document.getElementById('edit-cave-form');
          if (form) {
            form.style.display = 'block';
            form.classList.add('active');
          }
        } else {
          console.error("Edit cave select dropdown not found");
        }
      }, 200);
    }

    // Wired to the "Download Updated Database" buttons in the markup, which
    // call this with no arguments - it was missing entirely (the buttons
    // threw a ReferenceError on click), so this just supplies the data those
    // buttons expect from the current in-memory database.
    // After an edit that was opened from a cave's marker ("Edit"), go back
    // to the map where it was. Does nothing for edits started on the tab.
    function returnToMapAfterEdit() {
      const back = window.__editReturnToMap;
      window.__editReturnToMap = null;
      if (!back) return;
      document.querySelector('.tab[data-tab="map-tab"]').click();
      // the map redraws its markers (and re-fits its view) after a save, so
      // put the view back once that has settled
      const restore = (tries) => {
        if (typeof map === 'undefined' || !map) { if (tries < 30) setTimeout(() => restore(tries + 1), 100); return; }
        map.invalidateSize();
        map.setView(back.center, back.zoom, { animate: false });
        if (tries < 2) setTimeout(() => restore(tries + 1), 500);
      };
      setTimeout(() => restore(0), 300);
    }

    async function downloadUpdatedCaveData() {
      const data = window.caveDataStore || window.caveDatabase || [];
      const wm = await startExport('databasejs', data.length);
      if (!wm) return;
      downloadUpdatedCaveDataWithProperFormat(data, wm);
    }

    function downloadUpdatedCaveDataWithProperFormat(data, wm) {
      // Builds each cave with the same "readable" key order as before, but
      // serializes every value through JSON.stringify instead of hand-built
      // template strings. The old hand-built version only escaped double
      // quotes, so any cave whose notes/name/etc. contained a literal
      // newline (as merged multi-line notes now do) or an unescaped
      // backslash produced broken, unparseable JS - silently truncating or
      // scrambling everything after it in the downloaded file.
      const orderedKeys = [
        'id', 'name', 'county', 'type', 'latitude', 'longitude',
        'elevation', 'locationAccuracy', 'entranceType', 'fieldIndication',
        'entryStatus', 'ownerInfo', 'website', 'mapType', 'mapStatus', 'geology',
        'topoProvince', 'overallLength', 'length', 'vertical', 'waterDepth', 'pitch',
        'reporterName', 'reporterNSS', 'notes', 'equipment', 'exploration',
        'hazards', 'entrances', 'lastUpdated', 'updatedBy'
      ];

      const orderedCaves = data.map(cave => {
        const ordered = {};
        orderedKeys.forEach(key => {
          if (cave.hasOwnProperty(key) && cave[key] !== undefined) ordered[key] = cave[key];
        });
        for (const key in cave) {
          if (!orderedKeys.includes(key) && key !== 'lat' && key !== 'lng' && cave[key] !== undefined) {
            ordered[key] = cave[key];
          }
        }
        return ordered;
      });

      const formattedData = `/* ${wm.notice.replace(/\*\//g, '* /')} */\nconst caveDatabaseExportId = ${JSON.stringify(wm.exportId)};\nconst caveDatabase = ${JSON.stringify(orderedCaves, null, 2)};\n`;

      const blob = new Blob([formattedData], { type: 'text/javascript' });
      const url = URL.createObjectURL(blob);

      const a = document.createElement('a');
      a.href = url;
      a.download = `cave-database-${wm.exportId}.js`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    document.getElementById('cancel-edit').addEventListener('click', function() {
      // Reset the form
      document.getElementById('edit-cave-form').reset();
      
      // Hide the form if needed
      if (document.getElementById('edit-cave-form').classList.contains('active')) {
        document.getElementById('edit-cave-form').classList.remove('active');
      }
      returnToMapAfterEdit();
    });

    function initializeHeatmap() {
      console.log("Initializing heatmap...");
      
      if (typeof L.heatLayer !== 'function') {
        console.error("L.heatLayer function not found. Leaflet.heat plugin is not loaded properly.");
        return;
      }
      
      // Filter out any data points without valid coordinates
      const validCaves = caveDataStore.filter(cave => 
        cave.lat && cave.lng && 
        !isNaN(parseFloat(cave.lat)) && 
        !isNaN(parseFloat(cave.lng))
      );
      
      console.log(`Creating heatmap with ${validCaves.length} valid cave points`);
      
      // Create heatmap points with intensity based on cave type
      // Group points by location to increase intensity in areas with many caves
      const locationMap = new Map();
      
      validCaves.forEach(cave => {
        // Round coordinates to group nearby points (clustering)
        const roundedLat = parseFloat(cave.lat).toFixed(4);
        const roundedLng = parseFloat(cave.lng).toFixed(4);
        const key = `${roundedLat},${roundedLng}`;
        
        // Underwater caves get higher base intensity
        const baseIntensity = String(cave.type || '').includes('Underwater') ? 0.8 : 0.5;
        
        if (locationMap.has(key)) {
          // Increase intensity for overlapping points
          locationMap.set(key, {
            lat: parseFloat(cave.lat),
            lng: parseFloat(cave.lng),
            intensity: locationMap.get(key).intensity + baseIntensity,
            count: locationMap.get(key).count + 1
          });
        } else {
          locationMap.set(key, {
            lat: parseFloat(cave.lat),
            lng: parseFloat(cave.lng),
            intensity: baseIntensity,
            count: 1
          });
        }
      });
      
      // Convert the map to an array of points
      const heatPoints = Array.from(locationMap.values()).map(point => [
        point.lat,
        point.lng,
        Math.min(point.intensity, 3) // Cap intensity at 3 for better visualization
      ]);
      
      console.log("Generated heatmap points:", heatPoints.length);
      
      // Create the heatmap layer with proper options
      try {
        // Remove existing heatmap if it exists
        if (heatmapLayer && map && map.hasLayer(heatmapLayer)) {
          map.removeLayer(heatmapLayer);
        }
        
        // FIX: Remove duplicate minOpacity and set initial opacity from slider
        const opacitySlider = document.getElementById('heatmap-opacity');
        const initialOpacity = opacitySlider ? parseInt(opacitySlider.value, 10) / 100 : 0.5;
            
        heatmapLayer = L.heatLayer(heatPoints, {
          radius: 25,
          blur: 15,
          maxZoom: 19,
          max: 2.0, // Lower max value makes it easier to reach the red end of the spectrum
          minOpacity: 0.4,  // <-- allows lower transparency
          opacity: initialOpacity, // Set initial opacity
          gradient: getHeatmapGradient(),
          pane: 'heatmapPane'  // This is the key line

        });

        // Store original data for later use
        heatmapLayer._heatPoints = heatPoints;
        
        console.log("Heatmap layer created successfully with " + heatPoints.length + " points");
      } catch (error) {
        console.error("Error creating heatmap layer:", error);
      }
    }
   
    // Clean up any existing heatmap layer
    if (heatmapLayer && map.hasLayer(heatmapLayer)) {
      map.removeLayer(heatmapLayer);
    }

    // Toggle heatmap layer
    function toggleHeatmap(enabled) {
      console.log("Toggling waypoints heatmap:", enabled);

      if (!map) {
        console.error("Map not initialized!");
        return;
      }

      // Initialize heatmap if it doesn't exist yet
      if (!heatmapLayer) {
        initializeHeatmap();
      }

      if (!heatmapLayer) {
        console.error("Failed to create heatmap layer");
        return;
      }

      try {
        if (enabled) {
          // Add heatmap layer to map if not already there
          if (!map.hasLayer(heatmapLayer)) {
            heatmapLayer.addTo(map);
          }
          
          // Apply opacity setting
          updateHeatmapOpacity();
          
          // Also reset gradient to ensure proper colors
          resetHeatmapGradient();
        } else {
          // Remove heatmap layer if it's on the map
          if (map.hasLayer(heatmapLayer)) {
            map.removeLayer(heatmapLayer);
          }
        }
        console.log("Heatmap toggled successfully");
      } catch (error) {
        console.error("Error toggling heatmap layer:", error);
      }
    }

    // Toggle every individual cave marker on/off, independent of the
    // heatmap - cavesLayer keeps every marker added to it either way, this
    // just attaches/detaches the whole group from the map.
    function toggleWaypoints(enabled) {
      console.log("Toggling waypoints:", enabled);

      if (!map || !cavesLayer) {
        console.error("Map or caves layer not initialized!");
        return;
      }

      try {
        if (enabled) {
          if (!map.hasLayer(cavesLayer)) {
            cavesLayer.addTo(map);
          }
        } else {
          if (map.hasLayer(cavesLayer)) {
            map.removeLayer(cavesLayer);
          }
        }
      } catch (error) {
        console.error("Error toggling waypoints layer:", error);
      }
    }

    // ---- Interactive Map display settings (basemap, waypoints, hillshade,
    // heatmap, contour, labels) - saved on the account itself (not just the
    // browser/localStorage) so they're the same the next time this member
    // logs in, on any device. Mirrors the Statistics tab's
    // /api/stats-preferences pattern. Deliberately does NOT include the
    // cave filters (county/type/entry-status/map-status) or search term -
    // those are a one-off "what am I looking at right now" query, not a
    // display preference, so they reset to "all" on every fresh load like
    // they always have.
    let mapPreferencesLoaded = false;

    function currentBasemapType() {
      if (document.getElementById('topo-basemap')?.classList.contains('active')) return 'topo';
      if (document.getElementById('hillshade-basemap')?.classList.contains('active')) return 'hillshade';
      if (document.getElementById('osm-basemap')?.classList.contains('active')) return 'osm';
      return 'satellite';
    }

    function readMapPreferencesFromControls() {
      const getChecked = (id) => { const el = document.getElementById(id); return el ? el.checked : undefined; };
      const getNumber = (id) => { const el = document.getElementById(id); return el ? parseInt(el.value, 10) : undefined; };
      const getString = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
      return {
        basemap: currentBasemapType(),
        multiAngleHillshade: getChecked('multi-angle-hillshade'),
        hillshadeOpacity: getNumber('hillshade-opacity'),
        slopeLayer: getChecked('slope-layer'),
        slopeOpacity: getNumber('slope-opacity'),
        showWaypoints: getChecked('toggle-waypoints'),
        waypointSize: getNumber('waypoint-size'),
        waypointsHeatmap: getChecked('waypoints-heatmap'),
        reportedSinkholes: getChecked('reported-sinkholes'),
        heatmapOpacity: getNumber('heatmap-opacity'),
        heatmapGradient: getString('heatmap-gradient-style'),
        contourInterval: getNumber('contour-slider'),
        contourColor: getString('contour-color'),
        labelSize: getNumber('label-size'),
        labelOpacity: getNumber('label-opacity'),
      };
    }

    let saveMapPreferencesTimer = null;
    function scheduleSaveMapPreferences() {
      // Don't let applying a just-loaded preference set immediately
      // re-save itself (every control below is set programmatically by
      // loadMapPreferences(), which fires the same input/change events a
      // real user interaction would).
      if (!mapPreferencesLoaded) return;
      clearTimeout(saveMapPreferencesTimer);
      // Debounced well past a slider drag's rapid-fire 'input' events, so
      // dragging doesn't send a request per pixel - only once the user
      // settles on a value.
      saveMapPreferencesTimer = setTimeout(saveMapPreferences, 800);
    }

    async function saveMapPreferences() {
      try {
        await fetch('/api/map-preferences', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
          },
          body: JSON.stringify(readMapPreferencesFromControls())
        });
      } catch (error) {
        console.error('Error saving map preferences:', error);
      }
    }

    // Applies one saved value to a control and fires the same event its
    // own listener is wired to, so loading a preference re-uses that
    // control's existing apply logic instead of duplicating it here.
    function applyMapPreferenceSlider(id, value) {
      if (typeof value !== 'number' || isNaN(value)) return;
      const el = document.getElementById(id);
      if (!el) return;
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function applyMapPreferenceCheckbox(id, value) {
      if (typeof value !== 'boolean') return;
      const el = document.getElementById(id);
      if (!el) return;
      el.checked = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    async function loadMapPreferences() {
      try {
        const response = await fetch('/api/map-preferences', {
          headers: {
            'Authorization': 'Bearer ' + sessionStorage.getItem('sessionToken')
          }
        });
        if (!response.ok) return;
        const prefs = await response.json();
        if (!prefs || typeof prefs !== 'object') return;

        if (prefs.basemap && typeof switchBasemap === 'function') {
          switchBasemap(prefs.basemap);
        }

        applyMapPreferenceSlider('hillshade-opacity', prefs.hillshadeOpacity);
        applyMapPreferenceCheckbox('multi-angle-hillshade', prefs.multiAngleHillshade);
        applyMapPreferenceSlider('slope-opacity', prefs.slopeOpacity);
        applyMapPreferenceCheckbox('slope-layer', prefs.slopeLayer);

        applyMapPreferenceSlider('waypoint-size', prefs.waypointSize);
        applyMapPreferenceCheckbox('toggle-waypoints', prefs.showWaypoints);

        applyMapPreferenceSlider('heatmap-opacity', prefs.heatmapOpacity);
        if (prefs.heatmapGradient === 'classic' || prefs.heatmapGradient === 'vivid') {
          heatmapGradientStyle = prefs.heatmapGradient;
          const el = document.getElementById('heatmap-gradient-style');
          if (el) el.value = prefs.heatmapGradient;
        }
        applyMapPreferenceCheckbox('waypoints-heatmap', prefs.waypointsHeatmap);
        applyMapPreferenceCheckbox('reported-sinkholes', prefs.reportedSinkholes);

        if (typeof prefs.contourColor === 'string') {
          const el = document.getElementById('contour-color');
          if (el) {
            el.value = prefs.contourColor;
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
        applyMapPreferenceSlider('contour-slider', prefs.contourInterval);

        applyMapPreferenceSlider('label-size', prefs.labelSize);
        applyMapPreferenceSlider('label-opacity', prefs.labelOpacity);
      } catch (error) {
        console.error('Error loading map preferences:', error);
      } finally {
        // Only now does a user's own change start triggering auto-save -
        // see the guard at the top of scheduleSaveMapPreferences().
        mapPreferencesLoaded = true;
      }
    }

    // Wire every persistable control to auto-save (debounced) on change.
    // Deferred to DOMContentLoaded, same as loadCaveCounterBanner() above,
    // rather than assumed-safe at this script's own parse time.
    document.addEventListener('DOMContentLoaded', function attachMapPreferencesAutoSave() {
      const ids = [
        'multi-angle-hillshade', 'hillshade-opacity',
        'slope-layer', 'slope-opacity',
        'toggle-waypoints', 'waypoint-size',
        'waypoints-heatmap', 'heatmap-opacity', 'heatmap-gradient-style',
        'reported-sinkholes',
        'contour-slider', 'contour-color',
        'label-size', 'label-opacity',
      ];
      ids.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const eventType = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
        el.addEventListener(eventType, scheduleSaveMapPreferences);
      });
      ['satellite-basemap', 'topo-basemap', 'hillshade-basemap', 'osm-basemap'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', scheduleSaveMapPreferences);
      });
    });

    // New function that directly modifies the heat layer
    function setHeatmapOpacity(opacity) {
      if (!heatmapLayer || !map || !map.hasLayer(heatmapLayer)) return;
      
      try {
        // Method 1: Try standard Leaflet setOpacity
        if (typeof heatmapLayer.setOpacity === 'function') {
          heatmapLayer.setOpacity(opacity);
        }
        
        // Method 2: For Leaflet.heat specifically
        if (heatmapLayer._heat && heatmapLayer._heat.style) {
          heatmapLayer._heat.style.opacity = opacity;
        }
        
        // Method 3: Try to directly modify the canvas element
        const canvas = heatmapLayer._canvas || heatmapLayer._container;
        if (canvas && canvas.style) {
          canvas.style.opacity = opacity;
        }
        
        // Method 4: Redraw with new options
        if (typeof heatmapLayer.setOptions === 'function') {
          heatmapLayer.setOptions({ opacity: opacity });
        }
        
        // Force a redraw if possible
        if (typeof heatmapLayer.redraw === 'function') {
          heatmapLayer.redraw();
        }
        
        console.log("Applied heatmap opacity:", opacity, "using multiple methods");
      } catch (err) {
        console.error("Error setting heatmap opacity:", err);
      }
    }

    function resetHeatmapGradient() {
      if (!heatmapLayer || !map) return;
      
      try {
        // Re-apply the same gradient initializeHeatmap() used, so toggling
        // the heatmap off and back on never changes its colors.
        // Apply the gradient - different methods depending on implementation
        if (typeof heatmapLayer.setOptions === 'function') {
          heatmapLayer.setOptions({ gradient: getHeatmapGradient() });
        }
        
        // If it's using the standard Leaflet.heat implementation
        if (heatmapLayer._updateOptions) {
          heatmapLayer._updateOptions();
        }
        
        // Force a redraw
        if (typeof heatmapLayer.redraw === 'function') {
          heatmapLayer.redraw();
        }
        
        console.log("Heatmap gradient reset and applied");
      } catch (err) {
        console.error("Error resetting heatmap gradient:", err);
      }
    }

    function initializeLabelControls() {
      console.log("Initializing label controls...");
      
      // Get control elements
      const labelOpacitySlider = document.getElementById('label-opacity');
      const labelOpacityValue = document.getElementById('label-opacity-value');
      const labelSizeSlider = document.getElementById('label-size');
      const labelSizeValue = document.getElementById('label-size-value');
      
      if (!labelOpacitySlider || !labelOpacityValue || !labelSizeSlider || !labelSizeValue) {
        console.error("Label control elements not found!");
        return;
      }
      
      // When user moves the label opacity slider
      labelOpacitySlider.addEventListener('input', function() {
        const transparencyValue = parseInt(this.value, 10);
        const opacityValue = (100 - transparencyValue) / 100; // Convert to opacity (0-1)
        
        // Update the display value
        labelOpacityValue.textContent = transparencyValue + '%';
        
        // Apply new styles to tooltips
        updateTooltipStyles();
      });
      
      // When user moves the label size slider
      labelSizeSlider.addEventListener('input', function() {
        const sizeValue = parseInt(this.value, 10);

        // Update the display value
        labelSizeValue.textContent = sizeValue + 'px';

        // Get all tooltip elements
        const tooltips = document.querySelectorAll('.leaflet-tooltip.cave-label-tooltip');

        // Show or hide tooltips based on size
        tooltips.forEach(tooltip => {
          if (sizeValue === parseInt(labelSizeSlider.min, 10)) {
            tooltip.style.display = 'none';
          } else {
            tooltip.style.display = 'block';
          }
        });

        // Apply font size and opacity via CSS
        updateTooltipStyles();
      });

      
      console.log("Label controls initialized");
    }

    // Function to update tooltip styles based on slider values
    function updateTooltipStyles() {
      // Get current slider values
      const transparencyValue = parseInt(document.getElementById('label-opacity').value, 10);
      const opacity = (100 - transparencyValue) / 100;
      const fontSize = parseInt(document.getElementById('label-size').value, 10);
      
      // Apply styles to all tooltips
      document.querySelectorAll('.leaflet-tooltip.cave-label-tooltip').forEach(function(tooltip) {
        tooltip.style.backgroundColor = `rgba(255, 255, 255, ${opacity})`;
        tooltip.style.fontSize = `${fontSize}px`;
      });
      
      // Also update the CSS style for new tooltips that will be created
      let styleEl = document.getElementById('dynamic-tooltip-styles');
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'dynamic-tooltip-styles';
        document.head.appendChild(styleEl);
      }
      
      styleEl.innerHTML = `
        .leaflet-tooltip.cave-label-tooltip {
          background-color: rgba(255, 255, 255, ${opacity}) !important;
          font-size: ${fontSize}px !important;
        }
      `;
    }

    // Add this function to handle the search functionality
    function searchCave() {
      const searchTerm = document.getElementById('cave-search').value.trim().toLowerCase();
      
      if (!searchTerm) {
        alert("Please enter a search term");
        return;
      }
      
      // Filter caves by name containing the search term
      const matchingCaves = caveDataStore.filter(cave => 
        cave.name && cave.name.toLowerCase().includes(searchTerm)
      );
      
      if (matchingCaves.length === 0) {
        alert("No caves found matching your search term");
        return;
      }
      
      // Reset other filters to show all results
      document.getElementById('map-filter-county').value = 'all';
      document.getElementById('map-filter-type').value = 'all';
      document.getElementById('map-filter-status').value = 'all';
      document.getElementById('map-filter-map-status').value = 'all';
      activeSubmissionId = null;
      
      // Clear existing markers
      cavesLayer.clearLayers();
      
      // Add markers for all matching caves
      matchingCaves.forEach(cave => {
        // Determine marker color based on cave type and entry status
        let markerColor = String(cave.type || '').includes('Underwater') ? 
          mapIcons.underwaterCave.color : mapIcons.landCave.color;
          
        if (cave.entryStatus === 'C') {
          markerColor = mapIcons.commercial.color;
        } else if (['G', 'K'].includes(cave.entryStatus)) {
          markerColor = mapIcons.government.color;
        } else if (['P', 'F', 'R'].includes(cave.entryStatus)) {
          markerColor = mapIcons.private.color;
        }
        
        // Validate coordinates
        const lat = parseFloat(cave.lat);
        const lng = parseFloat(cave.lng);

        const isValid = (
          !isNaN(lat) &&
          !isNaN(lng) &&
          lat >= -90 && lat <= 90 &&
          lng >= -180 && lng <= 180
        );

        if (!isValid) {
          console.warn(`Skipping cave ${cave.id} due to invalid coordinates:`, cave.lat, cave.lng);
          return;
        }

        // Create marker
        const marker = L.circleMarker([lat, lng], {
          radius: waypointMarkerRadius,
          fillColor: markerColor,
          color: '#000000',
          weight: 1,
          opacity: 1,
          fillOpacity: 0.6
        });
        // Read by the 3D terrain view to label this cave's pin
        marker.caveName = cave.name || cave.id || '';

        
        // Add popup with cave info
        // Enhanced popup with all available data
        //
        // Every cave field below ultimately traces back to proposedData on
        // a member's submission (POST /api/pending-submissions), which is
        // stored and, once approved, merged into the live cave record with
        // no field-level restriction on content - so any field, not just
        // the obviously-freetext ones, could carry an HTML/script payload.
        // Since this whole block is handed to Leaflet's bindPopup()/
        // bindTooltip() as a raw HTML string (rendered via innerHTML), every
        // interpolated value is escaped with escapeStatsHtml() before it
        // goes in, the same helper already used for user-derived text
        // elsewhere in this file (e.g. the submission review cards, which
        // is why THIS view - the one place that was missed - could show a
        // payload that had already passed review looking harmless there).
        const entryStatusText = escapeStatsHtml(entryStatusOptions.find(option => option.code === cave.entryStatus)?.label || cave.entryStatus);

        // Format equipment codes
        const equipmentText = escapeStatsHtml(cave.equipment && Array.isArray(cave.equipment) && cave.equipment.length > 0
          ? cave.equipment.map(code => {
              const equipmentOptions = {
                'B': 'Boat/Flotation', 'D': 'Diving Gear', 'H': 'Handline', 'K': 'Kneepads',
                'L': 'Ladder', 'N': 'Normal Gear', 'R': 'Rope', 'S': 'Shovel/Dig',
                'W': 'Wetsuit', 'X': 'Special Equipment'
              };
              return `${code} - ${equipmentOptions[code] || code}`;
            }).join(', ')
          : 'None specified');

        // Format exploration possibilities
        const explorationText = escapeStatsHtml(cave.exploration && Array.isArray(cave.exploration) && cave.exploration.length > 0
          ? cave.exploration.map(code => {
              const explorationOptions = {
                'B': 'Blind Pit', 'C': 'Climb/Bolt', 'D': 'Possible Dig', 'E': 'Explosive Application',
                'N': 'No Chance', 'S': 'Extend Penetration', 'T': 'Too Tight', 'W': 'Water Too High'
              };
              return `${code} - ${explorationOptions[code] || code}`;
            }).join(', ')
          : 'None specified');

        // Format hazards
        let hazardsText = 'None reported';
        if (cave.hazards) {
          const hazardsList = [];
          if (cave.hazards.badAir) hazardsList.push('Bad Air');
          if (cave.hazards.unstable) hazardsList.push('Unstable Structure');
          if (cave.hazards.casualties) hazardsList.push('Known Casualties');
          if (cave.hazards.histoplasmosis) hazardsList.push('Histoplasmosis');
          hazardsText = hazardsList.length > 0 ? hazardsList.join(', ') : 'None reported';
          if (cave.hazards.notes) hazardsText += ` (${cave.hazards.notes})`;
        }
        hazardsText = escapeStatsHtml(hazardsText);
        // a cave with a hazard gets its popup in the hazard colour (see .hazard-popup in styles.css)
        const hazardous = caveHasHazard(cave);

        const safeName = escapeStatsHtml(cave.name);
        const safeType = escapeStatsHtml(cave.type);
        const safeEntryStatus = escapeStatsHtml(cave.entryStatus);
        const safeOwnerInfo = escapeStatsHtml(cave.ownerInfo || 'N/A');
        const websiteLink = caveWebsiteLink(cave);
        const safeReporterName = escapeStatsHtml(cave.reporterName || 'Unknown');
        const safeReporterNSS = escapeStatsHtml(cave.reporterNSS || cave.reporter || 'Unknown');
        const safeDate = escapeStatsHtml(cave.date || 'Unknown');
        const safeNotes = cave.notes ? escapeStatsHtml(cave.notes) : '';
        // cave.id is server-generated, but not from a trusted alphabet -
        // for a new_cave approval it's built from the submitter's county
        // value (see generateNextCaveId in server.js), so it must be
        // treated as untrusted here the same as every member-supplied
        // field above. safeId covers the HTML text below; jsId is for the
        // data-click (button action) attributes further down, which need a
        // correctly quoted-and-escaped JS string literal, not just HTML-
        // escaped text - same pattern as jsUsername in the Account
        // Management table.
        const safeId = escapeStatsHtml(cave.id);
        const jsId = escapeStatsHtml(JSON.stringify(cave.id));

        marker.bindPopup(`
          <div class="cave-popup">
            <h3>${safeId} – ${safeName}</h3>

            <div class="cave-popup-content">
              <!-- Basic Information -->
              <div style="margin-bottom: 10px;">
                <p><strong>Type:</strong> ${safeType}</p>
                <p><strong>State:</strong> ${(() => {
                  const resolved = resolveCaveStateAndCounty(cave);
                  return resolved.state ? escapeStatsHtml(getStateName(resolved.state)) : 'Unknown';
                })()}</p>
                <p><strong>County:</strong> ${(() => {
                  const resolved = resolveCaveStateAndCounty(cave);
                  return resolved.county ? escapeStatsHtml(`${resolved.county} - ${getCountyName(resolved.state, resolved.county)}`) : 'Unknown';
                })()}</p>
                <p><strong>Coordinates:</strong> ${escapeStatsHtml(Number(cave.lat).toFixed(6))}, ${escapeStatsHtml(Number(cave.lng).toFixed(6))}</p>
                <p><strong>Location Accuracy:</strong> ${(() => {
                  if (!cave.locationAccuracy) return 'Unknown';
                  const accuracyMap = {
                    'D': 'D - 5 feet (lidar)',
                    'E': 'E - 10 feet',
                    'F': 'F - 20 feet',
                    'G': 'G - 30 feet',
                    'H': 'H - 55 feet',
                    'I': 'I - 100 feet',
                    'J': 'J - 200 feet',
                    'K': 'K - 300 feet',
                    'L': 'L - 550 feet',
                    'M': 'M - 1000 feet',
                    'N': 'N - Mapped',
                    'U': 'U - Unknown'
                  };
                  return accuracyMap[cave.locationAccuracy] || escapeStatsHtml(cave.locationAccuracy);
                })()}</p>
              </div>

              <!-- Access & Entry -->
              <div style="margin-bottom: 10px;">
                <p><strong>Entry Status:</strong> ${safeEntryStatus} - ${entryStatusText}</p>
                <p><strong>Owner/Entity:</strong> ${safeOwnerInfo}</p>
                ${websiteLink ? `<p><strong>Website:</strong> ${websiteLink}</p>` : ''}
              </div>

              <!-- Physical Details -->
              <div style="margin-bottom: 10px;">
                <p><strong>Entrance Type:</strong> ${cave.entranceType ? escapeStatsHtml(`${cave.entranceType} - ${getEntranceTypeName(cave.entranceType)}`) : 'N/A'}</p>
                <p><strong>Field Indication:</strong> ${cave.fieldIndication ? escapeStatsHtml(`${cave.fieldIndication} - ${getFieldIndicationName(cave.fieldIndication)}`) : 'N/A'}</p>
                <p><strong>Elevation:</strong> ${escapeStatsHtml(cave.elevation || 'Unknown')} ft</p>
              </div>

              <!-- Dimensions -->
              <div style="margin-bottom: 10px;">
                ${cave.overallLength ? `<p><strong>Overall Length:</strong> ${escapeStatsHtml(cave.overallLength)} ft</p>` : ''}
                <p><strong>Horizontal Length:</strong> ${escapeStatsHtml(cave.length || 'Unknown')} ft</p>
                <p><strong>Vertical Extent:</strong> ${escapeStatsHtml(cave.vertical || 'Unknown')} ft</p>
                <p><strong>Water Depth:</strong> ${escapeStatsHtml(cave.waterDepth || cave.water || 'Unknown')} ft</p>
                <p><strong>Deepest Pitch:</strong> ${escapeStatsHtml(cave.pitch || 'Unknown')} ft</p>
              </div>

              <!-- Technical Details -->
              <div style="margin-bottom: 10px;">
                <p><strong>Geology:</strong> ${cave.geology ? escapeStatsHtml(`${cave.geology} - ${getGeologyName(cave.geology)}`) : 'Unknown'}</p>
                <p><strong>Map Type:</strong> ${(() => {
                  if (!cave.mapType) return 'Unknown';
                  const mapTypeMap = {
                    'K': 'K - Knotted Line and Compass',
                    'M': 'M - Mixed Methods',
                    'P': 'P - Pace and Compass',
                    'S': 'S - Sketch',
                    'T': 'T - Tape, Compass, Inclinometer',
                    'U': 'U - Unmapped'
                  };
                  return mapTypeMap[cave.mapType] || escapeStatsHtml(cave.mapType);
                })()}</p>
                <p><strong>Map Status:</strong> ${(() => {
                  if (!cave.mapStatus) return 'Unknown';
                  const mapStatusMap = {
                    'I': 'I - Improved Map',
                    'N': 'N - New Map / Survey',
                    'P': 'P - In Progress',
                    'R': 'R - Redraw of Old Map'
                  };
                  return mapStatusMap[cave.mapStatus] || escapeStatsHtml(cave.mapStatus);
                })()}</p>
              </div>

              <!-- Equipment & Exploration -->
              <div style="margin-bottom: 10px;">
                <p><strong>Equipment Needed:</strong> ${equipmentText}</p>
                <p><strong>Exploration Possibilities:</strong> ${explorationText}</p>
              </div>

              <!-- Safety Information -->
              <div style="margin-bottom: 10px;">
                <p><strong>Hazardous Conditions:</strong> <span class="${hazardous ? 'hazard-text' : ''}" style="color: ${hazardsText === 'None reported' ? 'green' : 'red'};">${hazardsText}</span></p>
              </div>

              <!-- Reporter Information -->
              <div style="margin-bottom: 10px;">
                <p><strong>Reporter:</strong> ${safeReporterName}</p>
                <p><strong>Reporter NSS #:</strong> ${safeReporterNSS}</p>
                <p><strong>Date:</strong> ${safeDate}</p>
              </div>

              <!-- Notes -->
              ${safeNotes ? `<div style="margin-bottom: 10px;"><p><strong>Notes:</strong> ${safeNotes}</p></div>` : ''}
            </div>

            <div class="popup-actions">
              <button class="btn-success cp-entry" data-click="openCaveProfile(${jsId})">Full Profile</button>
              <button class="btn-view-map" data-click="viewCaveNarrative(${jsId})">View Narrative</button>
              <button class="edit-cave-btn" data-click="editCaveFromMap(${jsId}, { fromMap: true })">Edit Cave</button>
              <button data-click="initiateMove(${jsId})">Click to Move</button>
              <button data-click="closePopup()">Close</button>
            </div>
          </div>
        `, hazardous ? { className: 'hazard-popup' } : undefined);

        // Add always-visible tooltip label
        marker.bindTooltip(`${safeId} – ${safeName}`, {
          permanent: true,
          direction: 'right',
          offset: [10, 0],
          className: 'cave-label-tooltip'
        });
        
        // Add marker to the caves layer
        marker.caveId = cave.id; // (found by focusOnCave)
        cavesLayer.addLayer(marker);
      });
      
      // If a single cave is found, zoom to it
      if (matchingCaves.length === 1) {
        const cave = matchingCaves[0];
        map.setView([cave.lat, cave.lng], 15);

        // Open the popup for the single result
        cavesLayer.eachLayer(function(layer) {
          if (layer.getPopup()?.getContent()?.includes(cave.id)) {
            layer.openPopup();
          }
        });
      } else {
        // Create a bounds object to fit all matching caves
        const bounds = L.latLngBounds(matchingCaves.map(cave => [cave.lat, cave.lng]));
        map.fitBounds(bounds, { padding: [50, 50] });
      }

      
      // Style tooltips after adding markers
      setTimeout(styleTooltips, 100);
      
      console.log(`Found ${matchingCaves.length} caves matching "${searchTerm}"`);
    }

    // Add this function to clear the search
    function clearSearch() {
      document.getElementById('cave-search').value = '';
      
      // Reset filters and reload all caves
      document.getElementById('map-filter-county').value = 'all';
      document.getElementById('map-filter-type').value = 'all';
      document.getElementById('map-filter-status').value = 'all';
      document.getElementById('map-filter-map-status').value = 'all';
      activeSubmissionId = null;
      
      // Reload all caves
      loadCavesToMap();
    }
    // The details of one cave, as text, for the GPX and KML exports
    function caveExportDescription(cave, resolved) {
      return `
    State: ${resolved.state || 'N/A'}
    County: ${resolved.county || 'N/A'}
    Cave ID: ${cave.id || 'N/A'}
    Record Type: ${cave.recordType || 'N/A'}
    Entrance No: ${cave.entranceNumber || '1'}
    Line No: ${cave.lineNumber || 'N/A'}
    Township: ${cave.township || 'N/A'}
    Range: ${cave.range || 'N/A'}
    Section: ${cave.section || 'N/A'}
    Section Part: ${cave.sectionPart || 'N/A'}
    Sub-Part: ${cave.subPart || 'N/A'}
    Location Accuracy: ${cave.locationAccuracy || 'N/A'}
    USGS Quad: ${cave.usgsQuad || 'N/A'}
    Topo Symbol: ${cave.topoSymbol || 'N/A'}
    Elevation: ${cave.elevation || 'N/A'}
    Ownership: ${cave.ownership || 'N/A'}
    Entry Status: ${cave.entryStatus || 'N/A'}
    Equipment Needed: ${Array.isArray(cave.equipment) ? cave.equipment.join('') : (cave.equipment || 'N/A')}
    Entrance Type: ${cave.entranceType || 'N/A'}
    Field Indication: ${cave.fieldIndication || 'N/A'}
    Location Info Type: ${cave.locationInfo || 'N/A'}
    Map Type: ${cave.mapType || 'N/A'}
    Map Status: ${cave.mapStatus || 'N/A'}
    Geologic Formation: ${cave.geology || 'N/A'}
    Topographic Province: ${cave.topoProvince || 'N/A'}
    Overall Length: ${cave.overallLength || 'N/A'}
    Horizontal Length: ${cave.length || 'N/A'}
    Vertical Extent: ${cave.vertical || 'N/A'}
    Max Water Depth: ${cave.waterDepth || cave.water || 'N/A'}
    Deepest Pitch: ${cave.pitch || 'N/A'}
    Exploration Possibility: ${Array.isArray(cave.exploration) ? cave.exploration.join('') : (cave.exploration || 'N/A')}
    Reporter NSS #: ${cave.reporter || cave.reporterNSS || 'N/A'}
    Date YYMM: ${cave.date || 'N/A'}
    Cave Type: ${cave.type || (cave.name && /spring|underwater|blue|grotto|sink|siphon/i.test(cave.name) ? 'Underwater Cave' : 'Land Cave')}
    Hazardous Conditions: ${cave.hazards ? [
            cave.hazards.badAir ? 'Bad Air' : '',
            cave.hazards.unstable ? 'Unstable' : '',
            cave.hazards.casualties ? 'Casualties' : '',
            cave.hazards.histoplasmosis ? 'Histoplasmosis' : ''
          ].filter(h => h).join(', ') : 'None'}
    Hazard Notes: ${cave.hazards?.notes || 'None'}
    Owner/Entity Info: ${cave.ownerInfo || 'None'}
    `.trim();
    }

    async function exportToGPX() {
      if (!Array.isArray(caveDataStore) || caveDataStore.length === 0) {
        alert('No cave data available to export.');
        return;
      }
      const wm = await startExport('gpx', caveDataStore.length);
      if (!wm) return;

      let gpx = `<?xml version="1.0" encoding="UTF-8"?>
    <!-- ${xmlText(wm.notice).replace(/--/g, '-')} -->
    <gpx version="1.1" creator="Florida Cave and Karst Survey" xmlns="http://www.topografix.com/GPX/1/1">
      <metadata>
        <name>Florida Cave and Karst Survey export ${xmlText(wm.exportId)}</name>
        <desc>${xmlText(wm.notice)}</desc>
        <author><name>${xmlText(wm.name)}</name></author>
        <keywords>${xmlText(wm.exportId)}</keywords>
      </metadata>
    `;

      caveDataStore.forEach(cave => {
        if ((cave.latitude || cave.lat) && (cave.longitude || cave.lng)) {
          const resolved = resolveCaveStateAndCounty(cave);
          let description = xmlText(caveExportDescription(cave, resolved));

          // Format the waypoint name as "Cave ID - Cave Name"
          const waypointName = `${cave.id || 'Unknown'} - ${(cave.name || 'Unnamed Cave')}`;
          
          gpx += `  <wpt lat="${cave.latitude || cave.lat}" lon="${cave.longitude || cave.lng}">
        <name>${waypointName.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</name>
        <desc>${description}</desc>
        <src>Export ${xmlText(wm.exportId)}</src>
      </wpt>
    `;
        }
      });

      gpx += `</gpx>`;

      const blob = new Blob([gpx], { type: 'application/gpx+xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `FCKS_Caves_${wm.exportId}.gpx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
    // The same caves as the GPX export, as KML for Google Earth: one pin per
    // cave, coloured by cave type, with the same details and export notice
    async function exportToKML() {
      if (!Array.isArray(caveDataStore) || caveDataStore.length === 0) {
        alert('No cave data available to export.');
        return;
      }
      const wm = await startExport('kml', caveDataStore.length);
      if (!wm) return;
      // KML colours are aabbggrr
      const styles = { land: 'ff22a033', underwater: 'ffd18a1e', other: 'ff3f5fd6' };
      let kml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${xmlText(wm.notice).replace(/--/g, '-')} -->
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>Florida Cave and Karst Survey export ${xmlText(wm.exportId)}</name>
  <description>${xmlText(wm.notice)}</description>
  <ExtendedData><Data name="exportId"><value>${xmlText(wm.exportId)}</value></Data><Data name="exportedFor"><value>${xmlText(wm.name)}</value></Data></ExtendedData>
${Object.entries(styles).map(([k, c]) => `  <Style id="${k}"><IconStyle><color>${c}</color><scale>0.9</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle><LabelStyle><scale>0.8</scale></LabelStyle></Style>`).join('\n')}
`;
      caveDataStore.forEach(cave => {
        const lat = parseFloat(cave.latitude != null ? cave.latitude : cave.lat);
        const lng = parseFloat(cave.longitude != null ? cave.longitude : cave.lng);
        if (!isFinite(lat) || !isFinite(lng) || (lat === 0 && lng === 0)) return;
        const resolved = resolveCaveStateAndCounty(cave);
        const type = String(cave.type || '');
        const style = /underwater/i.test(type) ? 'underwater' : /land/i.test(type) || !type ? 'land' : 'other';
        kml += `  <Placemark>
    <name>${xmlText(`${cave.id || 'Unknown'} - ${cave.name || 'Unnamed Cave'}`)}</name>
    <description>${xmlText(caveExportDescription(cave, resolved).replace(/^[ \t]+/gm, '') + '\n\nExport ' + wm.exportId)}</description>
    <styleUrl>#${style}</styleUrl>
    <Point><coordinates>${lng},${lat},0</coordinates></Point>
  </Placemark>
`;
      });
      kml += `</Document>
</kml>`;
      const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `FCKS_Caves_${wm.exportId}.kml`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    // Database search and filter functions
    function searchDatabase() {
      const searchTerm = document.getElementById('database-search').value.toLowerCase();
      filterDatabase(searchTerm);
    }

    function clearDatabaseSearch() {
      document.getElementById('database-search').value = '';
      document.getElementById('database-filter-county').value = 'all';
      document.getElementById('database-filter-type').value = 'all';
      document.getElementById('database-filter-status').value = 'all';
      document.getElementById('database-filter-entrance-type').value = 'all';
      filterDatabase();
    }

    function filterDatabase(searchTerm) {
      // The dropdowns call this with no argument: keep whatever is in the search box
      if (searchTerm === undefined) searchTerm = (document.getElementById('database-search').value || '').trim().toLowerCase();
      const county = document.getElementById('database-filter-county').value;
      const type = document.getElementById('database-filter-type').value;
      const status = document.getElementById('database-filter-status').value;
      const entranceType = document.getElementById('database-filter-entrance-type')?.value || 'all';

      let filteredData = [...caveDataStore];

      // Apply search term
      if (searchTerm) {
        filteredData = filteredData.filter(cave =>
          (cave.name && cave.name.toLowerCase().includes(searchTerm)) ||
          (cave.id && cave.id.toLowerCase().includes(searchTerm))
        );
      }

      // Apply county filter
      if (county !== 'all') {
        filteredData = filteredData.filter(cave => resolveCaveStateAndCounty(cave).county === county);
      }
      
      // Apply type filter
      if (type !== 'all') {
        if (type === 'land') {
          filteredData = filteredData.filter(cave => cave.type === 'Land Cave');
        } else if (type === 'underwater') {
          filteredData = filteredData.filter(cave => cave.type === 'Underwater Cave');
        }
      }
      
      // Apply status filter
      if (status !== 'all') {
        filteredData = filteredData.filter(cave => cave.entryStatus === status);
      }

      // Apply entrance type filter
      if (entranceType !== 'all') {
        filteredData = filteredData.filter(cave => cave.entranceType === entranceType);
      }

      // Update table with filtered data
      displayFilteredData(filteredData);
    }

    // Rendering the whole filtered set at once is fine at today's scale
    // (a couple hundred caves) but means rebuilding 1000s of DOM rows -
    // noticeably janky - on every search/filter change as the database
    // grows toward a complete Florida survey (low thousands of records).
    // Paginating by default keeps each render's DOM work bounded regardless
    // of how large the database gets, while "Show All" (caveDbShowAll)
    // lets someone opt into the slower full render when they actually want
    // to see/scroll everything at once rather than page through it. Export
    // CSV/Excel/GPX are unaffected either way - they already read from
    // caveDataStore directly, not from what's currently on screen.
    const CAVE_DB_PAGE_SIZE = 100;
    let caveDbFilteredData = [];
    let caveDbCurrentPage = 1;
    let caveDbShowAll = false;

    function displayFilteredData(filteredData) {
      caveDbFilteredData = filteredData;
      caveDbCurrentPage = 1;
      renderCaveDatabasePage();
    }

    function toggleCaveDatabaseShowAll() {
      caveDbShowAll = !caveDbShowAll;
      caveDbCurrentPage = 1;
      renderCaveDatabasePage();
    }

    function renderCaveDatabasePage() {
      const wrapper = document.getElementById("cave-database-scroll-wrapper");
      wrapper.innerHTML = "";

      const totalRows = caveDbFilteredData.length;
      const pageSize = caveDbShowAll ? Math.max(totalRows, 1) : CAVE_DB_PAGE_SIZE;
      const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
      if (caveDbCurrentPage > totalPages) caveDbCurrentPage = totalPages;
      const startIdx = (caveDbCurrentPage - 1) * pageSize;
      const pageData = caveDbFilteredData.slice(startIdx, startIdx + pageSize);
      renderCaveDatabasePaginationControls(totalRows, totalPages, startIdx, pageData.length);

      const table = document.createElement("table");
      table.className = "cave-data-table";

      const headers = [
        'State', 'County', 'Cave ID', 'Record Type', 'Entrance No', 'Line No',
        'Cave Name', 'Township', 'Range', 'Section', 'Section Part', 'Sub-Part',
        'Location Accuracy', 'USGS Quad', 'Topo Symbol', 'Elevation',
        'Ownership', 'Entry Status', 'Equipment Needed', 'Entrance Type',
        'Field Indication', 'Location Info Type', 'Map Type', 'Map Status',
        'Geologic Formation', 'Topographic Province', 'Cave Length',
        'Vertical Extent', 'Max Water Depth', 'Deepest Pitch',
        'Latitude', 'Longitude', 'Exploration Possibility',
        'Reporter NSS #', 'Date YYMM', 'Cave Type', 'Hazardous Conditions',
        'Hazard Notes', 'Owner/Entity Info', 'Actions'
      ];

      const thead = document.createElement("thead");
      const headerRow = document.createElement("tr");
      headers.forEach(header => {
        const th = document.createElement("th");
        th.textContent = header;
        headerRow.appendChild(th);
      });
      thead.appendChild(headerRow);
      table.appendChild(thead);

      // Add this page's data
      const tbody = document.createElement("tbody");
      pageData.forEach(cave => {
        const row = document.createElement("tr");
        const resolved = resolveCaveStateAndCounty(cave);

        // Add cells
        const cells = [
          resolved.state || '',
          resolved.county || '',
          cave.id,
          cave.recordType || '',
          cave.entranceNumber || '',
          cave.lineNumber || '',
          cave.name || '',
          cave.township || '',
          cave.range || '',
          cave.section || '',
          cave.sectionPart || '',
          cave.subPart || '',
          cave.locationAccuracy || '',
          cave.usgsQuad || '',
          cave.topoSymbol || '',
          cave.elevation || '',
          cave.ownership || '',
          cave.entryStatus || '',
          Array.isArray(cave.equipment) ? cave.equipment.join(',') : cave.equipment || '',
          cave.entranceType || '',
          cave.fieldIndication || '',
          cave.locationInfoType || '',
          cave.mapType || '',
          cave.mapStatus || '',
          cave.geologicFormation || '',
          cave.topographicProvince || '',
          cave.caveLength || '',
          cave.verticalExtent || '',
          cave.maxWaterDepth || '',
          cave.deepestPitch || '',
          cave.latitude || cave.lat || '',
          cave.longitude || cave.lng || '',
          Array.isArray(cave.explorationPossibility) ? cave.explorationPossibility.join(',') : cave.explorationPossibility || '',
          cave.reporterNSS || '',
          cave.dateYYMM || '',
          cave.caveType || '',
          cave.hazardousConditions || '',
          cave.hazardNotes || '',
          cave.ownerEntityInfo || '',
        ];
        
        cells.forEach((value, i) => {
          const td = document.createElement("td");
          if (i === 6 && value) {
            // the cave's name opens its Cave Profile
            const a = document.createElement('a');
            a.href = '#';
            a.className = 'cp-name-link';
            a.textContent = value;
            a.title = 'Open the full Cave Profile';
            a.addEventListener('click', (e) => { e.preventDefault(); openCaveProfile(cave.id); });
            td.appendChild(a);
          } else {
            td.textContent = value;
          }
          row.appendChild(td);
        });
        
        // Add action buttons
        const actionsTd = document.createElement("td");
        const profileBtn = document.createElement('button');
        profileBtn.className = 'btn-success cp-entry';
        profileBtn.textContent = 'Full Profile';
        profileBtn.title = 'Everything about this cave on one page';
        profileBtn.onclick = () => openCaveProfile(cave.id);
        actionsTd.appendChild(profileBtn);
        actionsTd.appendChild(document.createTextNode(' '));
        const viewBtn = document.createElement('button');
        viewBtn.className = 'btn-view-map view-on-map-btn';
        viewBtn.textContent = 'View on Map';
        viewBtn.dataset.caveId = cave.id;
        viewBtn.dataset.lat = cave.lat || cave.latitude;
        viewBtn.dataset.lng = cave.lng || cave.longitude;
        
        const editBtn = document.createElement('button');
        editBtn.className = 'btn-edit edit-cave-btn';
        editBtn.textContent = 'Edit';
        editBtn.onclick = function() {
          editCaveFromMap(cave.id);
        };
        
        actionsTd.appendChild(viewBtn);
        actionsTd.appendChild(document.createTextNode(' '));
        actionsTd.appendChild(editBtn);
        // Webmasters only: delete the cave (asks twice; see deleteCaveRecord)
        if (FCSRole.get() === 'webmaster') {
          const deleteBtn = document.createElement('button');
          deleteBtn.className = 'btn-danger delete-cave-btn';
          deleteBtn.textContent = 'Delete';
          deleteBtn.title = 'Delete this cave from the database';
          deleteBtn.onclick = () => deleteCaveRecord(cave.id, cave.name);
          actionsTd.appendChild(document.createTextNode(' '));
          actionsTd.appendChild(deleteBtn);
        }
        row.appendChild(actionsTd);
        
        tbody.appendChild(row);
      });

      table.appendChild(tbody);
      wrapper.appendChild(table);
    }

    // Deletes a cave after two confirmations. The server backs the whole
    // site up first, so it can be undone from Backups & Recovery.
    async function deleteCaveRecord(id, name) {
      const label = `${id}${name ? ' - ' + name : ''}`;
      if (!confirm(`Delete cave ${label} from the database?`)) return;
      if (!confirm(`Are you absolutely sure? ${label} will be removed for everyone.\n\nA backup is saved first, so it can be restored from Website Management > Backups & Recovery if needed.`)) return;
      try {
        const response = await fetch(`/api/caves/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmId: id }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Delete failed');
        const keep = (c) => c.id !== id;
        caveDataStore = caveDataStore.filter(keep);
        if (Array.isArray(window.caveDataStore)) window.caveDataStore = window.caveDataStore.filter(keep);
        caveDbFilteredData = caveDbFilteredData.filter(keep);
        renderCaveDatabasePage();
        alert(`Deleted ${label}.`);
      } catch (error) {
        alert('Could not delete the cave: ' + error.message);
      }
    }

    function renderCaveDatabasePaginationControls(totalRows, totalPages, startIdx, pageRowCount) {
      const container = document.getElementById("cave-database-pagination");
      container.innerHTML = "";

      const info = document.createElement("span");
      info.textContent = totalRows === 0
        ? "No caves match the current search/filters."
        : `Showing ${startIdx + 1}-${startIdx + pageRowCount} of ${totalRows}`;
      container.appendChild(info);

      // Only worth offering the toggle when there's more than one page's
      // worth of rows to begin with, or we're already showing all of them
      // (so there's a way back to the faster paginated view).
      if (totalRows > CAVE_DB_PAGE_SIZE || caveDbShowAll) {
        const toggleBtn = document.createElement("button");
        toggleBtn.textContent = caveDbShowAll
          ? `Show ${CAVE_DB_PAGE_SIZE} per page`
          : `Show All (${totalRows})`;
        toggleBtn.onclick = toggleCaveDatabaseShowAll;
        container.appendChild(toggleBtn);
      }

      if (totalPages <= 1) return;

      const prevBtn = document.createElement("button");
      prevBtn.textContent = "← Previous";
      prevBtn.disabled = caveDbCurrentPage === 1;
      prevBtn.onclick = () => {
        caveDbCurrentPage--;
        renderCaveDatabasePage();
      };
      container.appendChild(prevBtn);

      const pageLabel = document.createElement("span");
      pageLabel.textContent = `Page ${caveDbCurrentPage} of ${totalPages}`;
      container.appendChild(pageLabel);

      const nextBtn = document.createElement("button");
      nextBtn.textContent = "Next →";
      nextBtn.disabled = caveDbCurrentPage === totalPages;
      nextBtn.onclick = () => {
        caveDbCurrentPage++;
        renderCaveDatabasePage();
      };
      container.appendChild(nextBtn);
    }

    // Edit cave search functions
    function searchEditCave() {
      const searchTerm = document.getElementById('edit-cave-search').value.toLowerCase();
      const select = document.getElementById('edit-cave-select');
      
      // Clear current options
      select.innerHTML = '<option value="">-- Select a cave --</option>';
      
      // Filter caves based on search term
      const filteredCaves = caveDataStore.filter(cave => 
        (cave.name && cave.name.toLowerCase().includes(searchTerm)) ||
        (cave.id && cave.id.toLowerCase().includes(searchTerm))
      );
      
      // Sort by ID
      const sortedCaves = filteredCaves.sort((a, b) => 
        (a.id || '').localeCompare(b.id || '')
      );
      
      // Add filtered options
      sortedCaves.forEach(cave => {
        const option = document.createElement('option');
        option.value = cave.id;
        option.textContent = `${cave.id} – ${cave.name}`;
        select.appendChild(option);
      });
      
      if (filteredCaves.length === 0) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'No caves found';
        select.appendChild(option);
      }
    }

    function clearEditCaveSearch() {
      document.getElementById('edit-cave-search').value = '';
      populateEditCaveDropdown();
    }
  // Listen for changes to the number of entrances
      document.getElementById('edit-num-entrances').addEventListener('input', function() {
        generateAdditionalEntrances(this.value);
      });
      
      // Function to correctly generate additional entrances with elevation field
      function generateAdditionalEntrances(count) {
        const container = document.getElementById('additional-entrances-container');
        container.innerHTML = ''; // Clear existing
        
        const entranceCount = parseInt(count, 10) || 0;
        for (let i = 2; i <= entranceCount + 1; i++) { // Start at 2 (entrance #1 is the main entrance)
          const entranceDiv = document.createElement('div');
          entranceDiv.className = 'form-group';
          entranceDiv.innerHTML = `
            <h4>Entrance ${i}</h4>
            <div class="checkbox-group">
              <div class="checkbox-item">
                <label for="entrance-name-${i}">Entrance Name:</label>
                <input type="text" id="entrance-name-${i}" style="width: 220px;">
              </div>
              <div class="checkbox-item">
                <label for="entrance-type-${i}">Entrance Type:</label>
                <select id="entrance-type-${i}" style="width: 220px;">
                  <option value="">Select type</option>
                  <option value="E">E - Large Horizontal (20'+)</option>
                  <option value="K">K - Crawl</option>
                  <option value="L">L - Large walk-in</option>
                  <option value="H">H - Stoop or Duck Walk</option>
                  <option value="T">T - Artificial tunnel</option>
                  <option value="A">A - Artificial shaft</option>
                  <option value="B">B - Bottleneck/small but bells out</option>
                  <option value="C">C - Chimney or Climb</option>
                  <option value="O">O - Very wide pit (20'+)</option>
                  <option value="P">P - Pit</option>
                  <option value="S">S - Tight pit</option>
                </select>
              </div>
              <div class="checkbox-item">
                <label for="entrance-field-indication-${i}">Field Indication:</label>
                <select id="entrance-field-indication-${i}" style="width: 220px;">
                  <option value="">Select indication</option>
                  <option value="B">B - Bluff or outcrop</option>
                  <option value="F">F - Flat ground</option>
                  <option value="H">H - Dry hillside</option>
                  <option value="I">I - In-flowing stream</option>
                  <option value="O">O - Obscure</option>
                  <option value="Q">Q - Quarry</option>
                  <option value="S">S - Sink (dry)</option>
                  <option value="T">T - Tree cluster</option>
                  <option value="W">W - Wet weather stream</option>
                  <option value="P">P - Lake, pond or pool</option>
                  <option value="X">X - Spring</option>
                </select>
              </div>
              <div class="checkbox-item">
                <label for="entrance-entry-status-${i}">Entry Status:</label>
                <select id="entrance-entry-status-${i}" style="width: 220px;">
                  <option value="">Select status</option>
                  <option value="C">C - Commercial</option>
                  <option value="D">D - Destroyed or closed</option>
                  <option value="F">F - Forbidden by owner</option>
                  <option value="G">G - Government owned</option>
                  <option value="K">K - Government park</option>
                  <option value="L">L - Locked or gated</option>
                  <option value="N">N - Non-government preserve</option>
                  <option value="P">P - Private property</option>
                  <option value="R">R - Permission required</option>
                  <option value="W">W - Waiver required</option>
                </select>
              </div>
              <div class="checkbox-item">
                <label for="entrance-location-accuracy-${i}">Location Accuracy:</label>
                <select id="entrance-location-accuracy-${i}" style="width: 220px;">
                  <option value="">Select accuracy</option>
                  <option value="D">D - 5 feet (lidar)</option>
                  <option value="E">E - 10 feet</option>
                  <option value="F">F - 20 feet</option>
                  <option value="G">G - 30 feet</option>
                  <option value="H">H - 55 feet</option>
                  <option value="I">I - 100 feet</option>
                  <option value="J">J - 200 feet</option>
                  <option value="K">K - 300 feet</option>
                  <option value="L">L - 550 feet</option>
                  <option value="M">M - 1000 feet</option>
                  <option value="N">N - Mapped</option>
                  <option value="U">U - Unknown</option>
                </select>
              </div>
              <div class="checkbox-item">
                <label for="entrance-latitude-${i}">Latitude (Decimal Degrees):</label>
                <input type="number" id="entrance-latitude-${i}" step="any" style="width: 120px;">
              </div>
              <div class="checkbox-item">
                <label for="entrance-longitude-${i}">Longitude (Decimal Degrees):</label>
                <input type="number" id="entrance-longitude-${i}" step="any" style="width: 120px;">
              </div>
              <div class="checkbox-item">
                <label for="entrance-elevation-${i}">Entrance Elevation (ft):</label>
                <input type="number" id="entrance-elevation-${i}" style="width: 100px;" min="0" max="10000" placeholder="e.g., 350">
              </div>
            </div>
          `;
          container.appendChild(entranceDiv);
        }
      } 
      
      // Add this function to your code
      function updateHeatmapOpacity() {
      const opacitySlider = document.getElementById('heatmap-opacity');
      if (!opacitySlider) return;
      
      const opacityPercent = parseInt(opacitySlider.value, 10);
      const opacityValue = opacityPercent / 100;
      
      console.log("Updating heatmap opacity to:", opacityValue);
      
      // Use our specialized function
      setHeatmapOpacity(opacityValue);
      
      // Update display text
      const opacityValueDisplay = document.getElementById('heatmap-opacity-value');
      if (opacityValueDisplay) {
        opacityValueDisplay.textContent = opacityPercent + '%';
      }
    }
      
    // Main application initialization
    document.addEventListener('DOMContentLoaded', function() {
      // Your initialization code here
    });

  // Pending token for a login that's waiting on a 2FA code (see
  // handleVerifyTwoFactor()/handleResendTwoFactorCode() below). Only good
  // for /api/verify-2fa and /api/resend-2fa - the server rejects it on
  // every other route.
  window.pendingTwoFactorToken = null;

  // A plain GET of this page (e.g. a link-preview scraper reading it with
  // no login and no JS - see the <title>/og: tags in <head>) always sees
  // the generic title. Only once a real login succeeds, here, does the
  // page itself start saying which kind of account is using it.
  const ROLE_DISPLAY_NAMES = { member: 'Member', admin: 'Admin', webmaster: 'Webmaster' };
  function roleDisplayName(role) {
    return ROLE_DISPLAY_NAMES[role] || 'Member';
  }

  // Finishes a successful login (called directly for accounts without 2FA,
  // and from handleVerifyTwoFactor() once a 2FA code is confirmed) - stores
  // the session, shows the dashboard, and kicks off the initial data loads.
  // The webmaster and admin controls that aren't part of the page: the insides
  // of the Account Management and Website Management tabs, and the Upload Cave
  // Maps box. The server (GET /api/panels/:name) sends each only to an account
  // it confirms: webmasters get all three, admins the upload box, and the
  // Treasurer Account Management's dues view.
  // Each screen and the element it goes into
  const PANEL_BOXES = { 'account-management': 'account-management', 'website-management': 'website-management', 'cave-map-upload': 'cave-map-upload-panel' };
  async function loadPanels(role, isTreasurer) {
    const isWebmaster = role === 'webmaster', isAdmin = role === 'admin' || isWebmaster;
    const want = [];
    if (isWebmaster || isTreasurer) want.push('account-management');
    if (isWebmaster) want.push('website-management');
    want.push('cave-map-upload'); // members too: their maps wait for review
    await Promise.all(want.map(async (name) => {
      const box = document.getElementById(PANEL_BOXES[name]);
      if (!box) return;
      try {
        const resp = await fetch('/api/panels/' + name, { headers: { Authorization: 'Bearer ' + sessionStorage.getItem('sessionToken') } });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        box.innerHTML = await resp.text();
        if (name === 'cave-map-upload') mountMapUploadCavePicker();
      } catch (err) {
        console.error('Could not load ' + name + ':', err);
        box.innerHTML = '<p>This page couldn\'t be loaded. Log out and back in to try again.</p>';
      }
    }));
  }
  function clearPanels() {
    Object.values(PANEL_BOXES).forEach((id) => { const box = document.getElementById(id); if (box) box.innerHTML = ''; });
    ['account-management-tab', 'website-management-tab'].forEach((id) => { const t = document.getElementById(id); if (t) t.style.display = 'none'; });
  }

  function completeLogin(result) {
    console.log("Login successful for role:", result.role);
    window.pendingTwoFactorToken = null;

    const roleName = roleDisplayName(result.role);
    document.title = `Florida Cave and Karst Survey - ${roleName} Portal`;
    document.getElementById('main-header-title').textContent = `Florida Cave and Karst Survey - ${roleName} Portal`;
    document.getElementById('dashboard-heading').textContent = `${roleName} Dashboard`;

    // A notice closed during an earlier login shows again now
    try { sessionStorage.removeItem('dismissedBanner'); } catch (e) { /* storage blocked */ }

    // Store user information
    localStorage.setItem('username', result.username);
    // The page reads the role from the server-signed token itself (js/role.js),
    // not from browser storage, where it could be edited
    FCSRole.set(result.role, result.isTreasurer);
    try { localStorage.removeItem('role'); sessionStorage.removeItem('role'); } catch (e) { /* storage blocked */ }
    sessionStorage.setItem('sessionToken', result.token);
    if (result.assetToken) sessionStorage.setItem('assetToken', result.assetToken);
    else sessionStorage.removeItem('assetToken');
    // null (JSON "null") means unrestricted - admin/webmaster - same
    // convention the server uses (see getAllowedStatesForUser in server.js).
    sessionStorage.setItem('allowedStates', JSON.stringify(result.allowedStates ?? null));
    initializeStateSelectors();

    // Sent here from the Map Georeferencer because nobody was logged in
    // (/portal?next=georeferencer): go straight back to it, in this same
    // tab so it keeps the session just stored above.
    if (new URLSearchParams(location.search).get('next') === 'georeferencer') {
      location.replace('/map-georeferencer');
      return;
    }

    // Hide login, show dashboard
    document.getElementById('login-section').style.display = 'none';
    document.getElementById('dashboard').style.display = 'block';
    document.getElementById('logged-in-user').textContent =
      `Logged in as: ${result.username} (${result.role})`;
    const memberBadge = document.getElementById('member-number-badge');
    if (memberBadge) memberBadge.textContent = result.memberNumber ? `Member #${result.memberNumber}` : '';

    // Show/hide account management tab based on role. The Treasurer (any
    // member/admin a webmaster has given that permission) gets it too, with
    // a dues-only view - see js/membership.js.
    // The webmaster screens come from the server, which only sends them to
    // an account it confirms; their tabs appear once they've arrived.
    const accountTab = document.getElementById('account-management-tab');
    if (accountTab) accountTab.style.display = 'none';
    loadPanels(FCSRole.get(), !!result.isTreasurer).then(() => {
      if (accountTab) accountTab.style.display = (FCSRole.isWebmaster() || FCSRole.isTreasurer()) ? 'block' : 'none';
      toggleWebsiteManagementTabVisibility();
    });

    // Every role lands on the Interactive Map first after logging in,
    // instead of whatever tab happened to be marked active in the static
    // HTML. Clicking the real tab button (rather than just toggling CSS
    // classes by hand) runs its existing special-case setup too -
    // handleMapTabClick() initializes the Leaflet map - exactly like a
    // normal click would, the same pattern already used elsewhere (e.g.
    // searchEditCave()'s jump to the Edit Cave Data tab).
    const defaultTab = document.querySelector('.tab[data-tab="map-tab"]');
    if (defaultTab) defaultTab.click();

    // "What's new" card: lists site updates this account hasn't seen yet
    // (nothing shows if there are none). See js/site-updates.js.
    if (window.SiteUpdates) SiteUpdates.checkAfterLogin();
    // Tip pop-ups for each part of the site (js/tips.js); they wait for the card above
    if (window.FCSTips) FCSTips.startAfterLogin();
    // Membership dues status by "Logged in as" (see js/membership.js)
    if (window.Membership) Membership.afterLogin();
    // Votes and Meetings tabs, shown only while there is something on (js/meetings-votes.js)
    if (window.MeetingsVotes) MeetingsVotes.afterLogin();
    // "Who's online" notice (webmaster/admin/Treasurer only - see
    // js/active-sessions.js, which no-ops for everyone else)
    if (window.ActiveSessions) ActiveSessions.start();

    // One status fetch, two uses: applyHiddenTabs() runs for every role
    // (unlike the maintenance block below, hidden tabs apply to
    // admin/webmaster too), and a member who reached the app (via /portal)
    // while maintenance mode is on can technically log in, but every API
    // call they'd make is 503'd server-side (see the maintenance-mode gate
    // in server.js) - show them one clear message instead of a dashboard
    // full of failed requests. Admin/webmaster are never blocked by
    // maintenance mode, matching the server-side gate.
    loadSiteStatus().then(status => {
      if (!status) return;
      applyHiddenTabs(status.hiddenTabs || []);
      applyHiddenMapTools(status.hiddenMapTools || []);
      if (result.role === 'member' && status.maintenanceMode) {
        showMaintenanceBlockForMember(status.maintenanceMessage);
      }
    });

    updateTwoFactorStatusUI(!!result.twoFactorEnabled);

    // Load submissions and database
    loadSubmissions();
    loadApprovedSubmissions();

    // The cave database (and anything that depends on it, like the
    // narrative dropdown) is only fetchable now that we're authenticated -
    // nothing tries to load it before this point.
    window.loadCaveDatabaseFromServer().then(function() {
      updateCaveDataStore();
      initializeNarrativeDataAfterLogin();
    });

    // Add enter key support for database search
    const databaseSearch = document.getElementById('database-search');
    if (databaseSearch) {
      databaseSearch.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') {
          searchDatabase();
        }
      });
    }

    // Add enter key support for edit cave search
    const editCaveSearch = document.getElementById('edit-cave-search');
    if (editCaveSearch) {
      editCaveSearch.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') {
          searchEditCave();
        }
      });
    }

    // Cave maps dropdown change handler
    const caveMapsDropdown = document.getElementById('cave-maps-dropdown');
    if (caveMapsDropdown) {
      caveMapsDropdown.addEventListener('change', function() {
        showCaveMapPreview(this.value);
      });
    }

    // Download button handler
    const downloadBtn = document.getElementById('download-cave-map');
    if (downloadBtn) {
      downloadBtn.addEventListener('click', downloadCaveMap);
    }

    // The file type filter applies as soon as it's picked
    const caveMapsType = document.getElementById('cave-maps-type');
    if (caveMapsType) caveMapsType.addEventListener('change', searchCaveMaps);

    // Search enter key support
    const caveMapsSearch = document.getElementById('cave-maps-search');
    if (caveMapsSearch) {
      caveMapsSearch.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') {
          searchCaveMaps();
        }
      });
    }

    // Initialize map if map tab is already active
    if (document.querySelector('[data-tab="map-tab"]').classList.contains('active')) {
      console.log("Map tab is already active, initializing map");
      setTimeout(function () {
        initializeMap();
      }, 100);
    }
  }

  // Verifies the code from the 2FA email and, on success, finishes the login.
  async function handleVerifyTwoFactor() {
    const code = document.getElementById('two-factor-code').value.trim();
    if (!window.pendingTwoFactorToken) {
      alert('Your login session expired. Please log in again.');
      showLogin();
      return;
    }
    if (!code) {
      alert('Please enter the 6-digit code from your email.');
      return;
    }

    const verifyBtn = document.getElementById('verify-2fa-btn');
    if (verifyBtn) verifyBtn.disabled = true;

    try {
      const response = await fetch('/api/verify-2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ twoFactorToken: window.pendingTwoFactorToken, code })
      });
      const result = await response.json();

      if (response.ok && result.success) {
        completeLogin(result);
      } else {
        throw new Error(result.error || 'Verification failed');
      }
    } catch (error) {
      console.error('2FA verification error:', error);
      alert(error.message);
    } finally {
      if (verifyBtn) verifyBtn.disabled = false;
    }
  }

  // Requests a fresh code for the login currently waiting on one.
  async function handleResendTwoFactorCode() {
    if (!window.pendingTwoFactorToken) {
      alert('Your login session expired. Please log in again.');
      showLogin();
      return;
    }

    try {
      const response = await fetch('/api/resend-2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ twoFactorToken: window.pendingTwoFactorToken })
      });
      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || 'Could not resend the code');
      }
      alert(result.message || 'A new code has been sent.');
    } catch (error) {
      console.error('Resend 2FA error:', error);
      alert(error.message);
    }
  }

  // Reflects the logged-in user's 2FA status in the dashboard header and
  // keeps a copy in sessionStorage so handleToggleTwoFactor() below knows
  // which direction to toggle without an extra round trip.
  function updateTwoFactorStatusUI(enabled) {
    sessionStorage.setItem('twoFactorEnabled', enabled ? 'true' : 'false');
    const statusEl = document.getElementById('twofa-status');
    const toggleBtn = document.getElementById('twofa-toggle-btn');
    if (statusEl) statusEl.textContent = enabled ? '🔒 2FA: On' : '2FA: Off';
    if (toggleBtn) toggleBtn.textContent = enabled ? 'Disable 2FA' : 'Enable 2FA';
  }

  // Settings cog dropdown in the dashboard header - holds 2FA/Change
  // Username/Change Password behind one icon so the header doesn't wrap
  // into a row of buttons. Log Out stays outside this menu.
  function toggleSettingsMenu() {
    const dropdown = document.getElementById('settings-menu-dropdown');
    const btn = document.getElementById('settings-menu-btn');
    if (!dropdown) return;
    const show = dropdown.style.display === 'none' || !dropdown.style.display;
    dropdown.style.display = show ? 'block' : 'none';
    if (btn) btn.setAttribute('aria-expanded', show ? 'true' : 'false');
  }

  function closeSettingsMenu() {
    const dropdown = document.getElementById('settings-menu-dropdown');
    const btn = document.getElementById('settings-menu-btn');
    if (dropdown) dropdown.style.display = 'none';
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  document.addEventListener('click', function (event) {
    const container = document.querySelector('.settings-menu-container');
    if (container && !container.contains(event.target)) closeSettingsMenu();
  });

  // Lets the logged-in user turn their own 2FA on or off. Disabling it
  // weakens the account, so the server requires the current password to
  // confirm that (see /api/toggle-2fa) - prompt() mirrors how this app
  // already collects short one-off input elsewhere (e.g. rejectSubmission()).
  async function handleToggleTwoFactor() {
    const enabling = sessionStorage.getItem('twoFactorEnabled') !== 'true';

    let password = null;
    if (enabling) {
      if (!confirm('Enable two-factor authentication? A verification code will be emailed to you each time you log in.')) return;
    } else {
      password = prompt('Enter your password to confirm turning off two-factor authentication:');
      if (password === null) return; // user canceled
      if (!password) {
        alert('Password is required to disable two-factor authentication.');
        return;
      }
    }

    try {
      const response = await fetch('/api/toggle-2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: enabling, password })
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || 'Could not update two-factor authentication.');
      }
      updateTwoFactorStatusUI(result.twoFactorEnabled);
      alert(result.message);
    } catch (error) {
      console.error('Toggle 2FA error:', error);
      alert(error.message);
    }
  }

  // Shows/hides the inline "Change Password" panel in the dashboard header -
  // handy right after a first login on temporary/shared credentials, or for
  // routine rotation, without having to go through the forgot-password
  // email flow.
  function toggleChangeUsernameForm(show) {
    const form = document.getElementById('change-username-form');
    const nowVisible = show === undefined ? form.style.display === 'none' : show;
    form.style.display = nowVisible ? 'block' : 'none';
    document.getElementById('change-username-new').value = '';
    document.getElementById('change-username-password').value = '';
    if (nowVisible) document.getElementById('change-username-new').focus();
  }

  async function handleChangeUsername() {
    const newUsername = document.getElementById('change-username-new').value.trim();
    const currentPassword = document.getElementById('change-username-password').value;

    if (!newUsername || !currentPassword) {
      alert('Please fill in both fields.');
      return;
    }

    const submitBtn = document.getElementById('change-username-submit-btn');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const response = await fetch('/api/change-username', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newUsername, currentPassword })
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not change username.');
      }

      // The server issued a fresh token carrying the new username (the old
      // one, still in sessionStorage, no longer matches any account) - swap
      // it in immediately, or every request from here on would fail as
      // soon as the server looks the (now wrong) username back up.
      sessionStorage.setItem('sessionToken', result.token);
      if (result.assetToken) sessionStorage.setItem('assetToken', result.assetToken);
      localStorage.setItem('username', result.username);
      const loggedInUserEl = document.getElementById('logged-in-user');
      if (loggedInUserEl) {
        loggedInUserEl.textContent = loggedInUserEl.textContent.replace(
          /Logged in as: \S+/,
          `Logged in as: ${result.username}`
        );
      }

      alert(result.message || 'Username updated.');
      toggleChangeUsernameForm(false);
    } catch (error) {
      console.error('Change username error:', error);
      alert(error.message);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  function toggleChangePasswordForm(show) {
    const form = document.getElementById('change-password-form');
    const nowVisible = show === undefined ? form.style.display === 'none' : show;
    form.style.display = nowVisible ? 'block' : 'none';
    document.getElementById('change-password-current').value = '';
    document.getElementById('change-password-new').value = '';
    document.getElementById('change-password-confirm').value = '';
    if (nowVisible) document.getElementById('change-password-current').focus();
  }

  async function handleChangePassword() {
    const currentPassword = document.getElementById('change-password-current').value;
    const newPassword = document.getElementById('change-password-new').value;
    const confirmPassword = document.getElementById('change-password-confirm').value;

    if (!currentPassword || !newPassword || !confirmPassword) {
      alert('Please fill in all three fields.');
      return;
    }
    if (newPassword !== confirmPassword) {
      alert('New password and confirmation do not match.');
      return;
    }
    if (newPassword.length < 10) {
      // Must match MIN_PASSWORD_LENGTH in server.js.
      alert('New password must be at least 10 characters long.');
      return;
    }

    const submitBtn = document.getElementById('change-password-submit-btn');
    if (submitBtn) submitBtn.disabled = true;

    try {
      const response = await fetch('/api/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword })
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not change password.');
      }
      // Changing the password signs out every older session; the server
      // hands back a fresh token so this one carries on.
      if (result.token) sessionStorage.setItem('sessionToken', result.token);
      if (result.assetToken) sessionStorage.setItem('assetToken', result.assetToken);
      alert(result.message || 'Password updated.');
      toggleChangePasswordForm(false);
    } catch (error) {
      console.error('Change password error:', error);
      alert(error.message);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  // Fixed login functionality
  document.addEventListener('DOMContentLoaded', function() {
    console.log("Webmaster page loaded - setting up login handler");
    
    // Add this line at the beginning
    addTooltipStyles();

    // Get login button and attach event listener
    const loginBtn = document.getElementById('login-btn');
    if (loginBtn) {
      loginBtn.addEventListener('click', handleLogin);
      console.log("Login button event listener attached");
    } else {
      console.error("Login button not found!");
    }
    
    // Also handle form submission (in case user presses Enter in password field)
    const loginForm = document.querySelector('.login-form');
    if (loginForm) {
      loginForm.addEventListener('submit', function(e) {
        e.preventDefault();
        handleLogin();
      });
      console.log("Login form submission handler attached");
    }
    
    // Login handler function
    async function handleLogin() {
      const username = document.getElementById('username').value.trim();
      const password = document.getElementById('password').value;

      if (!username || !password) {
        alert('Please enter both username and password.');
        return;
      }

      console.log("Login attempt with username: " + username);

      try {
        const response = await fetch('/api/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            username: username,
            password: password
          })
        });

        const result = await parseJsonResponse(response);

        // The "access denied" lockout screen (GET /security-lockout): the
        // wagging-finger version once the server locks this computer out of
        // the account (6 wrong passwords in a row by default - the server
        // counts them, and the 5th reply carries a warning); the attack
        // version for an account restricted for misuse
        if (result && result.restricted) {
          window.location.href = '/security-lockout?mode=attack';
          return;
        }
        // Only for a real lockout. A webmaster is never locked out, and an
        // address that's just busy gets "try again in a few minutes".
        if (response.status === 429 && result && result.lockout === 'password') {
          window.location.href = '/security-lockout?mode=password';
          return;
        }

        if (response.ok && result.twoFactorRequired) {
          // Correct password, but this account has 2FA enabled - a code was
          // just emailed. Hold the pending token and switch to the code entry
          // form; completeLogin() only runs once that code is verified.
          window.pendingTwoFactorToken = result.twoFactorToken;
          showTwoFactorForm();
        } else if (response.ok && result.success) {
          completeLogin(result);
        } else if (result.emailUnconfirmed) {
          await offerResendVerification(username, password);
        } else {
          throw new Error(result.error || 'Login failed');
        }
      } catch (error) {
        console.error('Login error:', error);
        alert('Login failed: ' + error.message);
      }
    }

    
    // Setup logout
    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', function() {
        // Best-effort: tells the server to drop this account from the
        // "who's online" count right away instead of waiting for it to
        // age out. Fired before the token below is cleared (it's what
        // authenticates the call) and never awaited - logout proceeds
        // immediately either way.
        const sessionToken = sessionStorage.getItem('sessionToken');
        if (sessionToken) {
          fetch('/api/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionToken } })
            .catch(() => {});
        }

        // Clear every piece of session state, not just the username - the
        // session token in particular must not survive logout, or it would
        // stay valid (and usable) for up to 8 hours after someone thought
        // they'd logged out on a shared machine.
        localStorage.removeItem('username');
        localStorage.removeItem('role');
        sessionStorage.removeItem('role');
        sessionStorage.removeItem('sessionToken');
        sessionStorage.removeItem('fcs-narrative-cave'); // (the next person to sign in here starts fresh)
        sessionStorage.removeItem('assetToken');
        sessionStorage.removeItem('twoFactorEnabled');
        sessionStorage.removeItem('isTreasurer');
        FCSRole.clear();
        clearPanels();
        stopSecurityLogsPolling();
        if (window.SiteUpdates) { SiteUpdates.hide(); SiteUpdates.stopPolling(); }
        if (window.FCSTips) FCSTips.stop();
        if (window.Membership) Membership.hide();
        if (window.ActiveSessions) ActiveSessions.stop();
        window.caveDatabase = undefined;
        window.caveDataStore = undefined;
        document.title = 'Florida Cave and Karst Survey';
        document.getElementById('main-header-title').textContent = 'Florida Cave and Karst Survey';
        document.getElementById('login-section').style.display = 'block';
        document.getElementById('dashboard').style.display = 'none';
        const exportBar = document.getElementById('export-bar');
        if (exportBar) exportBar.style.display = 'none';
        document.getElementById('username').value = '';
        document.getElementById('password').value = '';
        // Reset which auth form is shown - without this, logging out while
        // the "enter verification code" form happened to be the last one
        // displayed (e.g. from a 2FA login) would leave it showing instead
        // of the actual login form the next time #login-section appears.
        showLogin();
      });
    }

    // Tab switching functionality
    document.querySelectorAll('.tab').forEach(tab => {
      tab.addEventListener('click', function() {
        // Stop here unconditionally; the account-management/webmaster
        // branch below starts it back up if that's where we're headed.
        // Covers leaving the tab for any other one, and avoids stacking a
        // second interval on top of an existing one if it's re-clicked.
        stopSecurityLogsPolling();

        // Remove active class from all tabs and content
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
        
        // Add active class to clicked tab and corresponding content
        this.classList.add('active');
        const tabContentId = this.getAttribute('data-tab');
        document.getElementById(tabContentId).classList.add('active');
        
        // Special handling for map tab
        if (tabContentId === 'map-tab') {
          setTimeout(handleMapTabClick, 100); // Small delay to ensure DOM is updated
        }
        
        // Add this block to handle the edit-cave-tab
        if (tabContentId === 'edit-cave-tab') {
          console.log("Edit Cave Data tab clicked, refreshing dropdown");
          populateEditCaveDropdown();
          if (typeof window.loadMySubmissions === 'function') window.loadMySubmissions();
          
          // Make sure the form container is visible
          const formContainer = document.getElementById('edit-cave-form-container');
          if (formContainer) {
            formContainer.style.display = 'block';
          }

          // Always show the form
          const form = document.getElementById('edit-cave-form');
          if (form) {
            form.style.display = 'block';
            form.classList.add('active');
          }
        }

        // ADD THIS NEW CODE HERE:
        if (tabContentId === 'cave-database') {
          console.log("Cave Database tab clicked");
          
          // Initialize the search/filter state
          document.getElementById('database-search').value = '';
          document.getElementById('database-filter-county').value = 'all';
          document.getElementById('database-filter-type').value = 'all';
          document.getElementById('database-filter-status').value = 'all';
          document.getElementById('database-filter-entrance-type').value = 'all';
          caveDbShowAll = false;

          // Show all data
          filterDatabase();
        }

        // ADD THE NARRATIVE TAB HANDLER RIGHT HERE:
        if (tabContentId === 'narrative-tab') {
          console.log("Narrative tab clicked");
          // Make sure cave data is available and dropdown is populated
          if (typeof caveDataStore !== 'undefined' && caveDataStore.length > 0) {
            const search = document.getElementById('narrative-search');
            populateNarrativeDropdown(search ? search.value.trim() : '');
            restoreNarrativeCave();
          } else {
            console.log("Cave data not available when narrative tab clicked");
          }
          // Load narrative activity log
          loadNarrativeLog();
        }

        // Cave Maps Collection tab handling
        if (tabContentId === 'cave-maps-section') {
          console.log("Cave Maps Collection tab clicked");
          loadCaveMapsCollection();
        }

        // Add this to your existing tab click handler
        if (tabContentId === 'account-management') {
          const currentRole = FCSRole.get();
          // (a webmaster's comes with loadAccountManagement below)
          if (currentRole !== 'webmaster' && FCSRole.isTreasurer() && window.NssVerify) NssVerify.show();
          if (currentRole === 'webmaster') {
            if (window.Membership) Membership.showWebmasterView();
            loadAccountManagement();
            startSecurityLogsPolling();
          } else if (FCSRole.isTreasurer() && window.Membership) {
            Membership.showTreasurerView();
          } else {
            alert('Access denied. Only webmasters and the Treasurer can access account management.');
            return;
          }
        }

        if (tabContentId === 'website-management') {
          const currentRole = FCSRole.get();
          if (currentRole !== 'webmaster') {
            alert('Access denied. Only webmasters can access website management.');
            return;
          }
          loadWebsiteManagementSettings();
          loadSecurityAlerts();
          loadBackups();
          if (window.loadHomeStorage) window.loadHomeStorage();
          if (window.loadHomeBackup) window.loadHomeBackup();
        }

        if (tabContentId === 'statistics') {
          updateStatistics();
        }
      });
    });



    // Attach event listeners for the "View on Map" buttons
    document.addEventListener('click', function(event) {
      // View individual cave on map
      if (event.target.classList.contains('view-on-map-btn')) {
        const caveId = event.target.dataset.caveId;
        const lat = parseFloat(event.target.dataset.lat);
        const lng = parseFloat(event.target.dataset.lng);
        
        // Switch to the map tab
        document.querySelector('[data-tab="map-tab"]').click();
        
        // Focus on this specific cave
        focusOnCave(caveId, lat, lng);
      }
      
      // View all caves from a submission on map
      if (event.target.classList.contains('view-submission-on-map')) {
        const submissionId = event.target.dataset.submissionId;
        
        // Switch to the map tab
        document.querySelector('[data-tab="map-tab"]').click();
        
        // Set the active submission and filter map to show only these caves
        showSubmissionOnMap(submissionId);
      }
      
      // View all caves in database on map
      if (event.target.classList.contains('view-all-caves-on-map')) {
        // Switch to the map tab
        document.querySelector('[data-tab="map-tab"]').click();
        
        // Reset filters and show all caves
        resetMapFilters();
      }
    });
  });
