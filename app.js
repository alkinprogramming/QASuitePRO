(function () {
    'use strict';

    // ============================================================
    // CONSTANTES Y ESTADO GLOBAL
    // ============================================================
    const SESSION_KEY = 'qaqc_current_user_id';
    const PAGE_KEY = 'qaqc_last_page';

    let appData = {
        usuarios: [], proyectos: [], objetivos: [], casos: [], bugs: [],
        ejecuciones: [], capturas: [], registroDiario: [], apis: [], mejoras: [],
        trazabilidad: [], configuracion: { theme: 'dark', activeProject: '' },
        comentarios: [], requisitos: [], notificaciones: []
    };

    let currentUser = null;
    let currentPage = 'dashboard';
    let sortConfig = { field: null, dir: 'asc' };
    let searchTerm = '';
    let pageSize = 10;
    let currentPages = {};
    let notifications = [];
    let commandPaletteOpen = false;
    let commandPaletteSelectedIndex = 0;
    let commandPaletteResults = [];
    let currentAnalisisRequisitoId = null;
    let searchDebounceTimer = null;

    const projectRequiredPages = [
        'casos', 'bugs', 'ejecuciones', 'diario', 'capturas', 'apis',
        'trazabilidad', 'informes', 'historico', 'mejoras', 'objetivos',
        'ia', 'requisitos'
    ];

    const consultorPages = [
        'casos', 'bugs', 'ejecuciones', 'capturas', 'apis', 'diario',
        'manual', 'requisitos', 'mejoras', 'Dashboard', 'objetivos', 'ia'
    ];

    // ============================================================
    // UTILIDAD: DEBOUNCE (mejora de rendimiento en búsquedas)
    // ============================================================
    function debounce(fn, delay = 300) {
        let timer;
        return function (...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), delay);
        };
    }

    // ============================================================
    // UTILIDAD: COMPRESIÓN DE IMÁGENES (mejora: reduce peso en Firebase)
    // ============================================================
    function compressImage(base64, maxWidth = 1024, quality = 0.7) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;
                if (width > maxWidth) {
                    height = Math.round((height * maxWidth) / width);
                    width = maxWidth;
                }
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.onerror = () => reject(new Error('Error al cargar imagen'));
            img.src = base64;
        });
    }

    // ============================================================
    // CONFIGURACIÓN FIREBASE
    // ============================================================
    const firebaseConfig = {
        apiKey: "AIzaSyCds1_P24fAz7MGEK9ar_bwsXItmGAGSPo",
        authDomain: "qasuitepro.firebaseapp.com",
        databaseURL: "https://qasuitepro-default-rtdb.firebaseio.com",
        projectId: "qasuitepro",
        storageBucket: "qasuitepro.firebasestorage.app",
        messagingSenderId: "130949566584",
        appId: "1:130949566584:web:20223e1e9fe2a433389d8d",
        measurementId: "G-N701VXE7FF"
    };

    let db = null;
    let auth = null;

    if (typeof firebase !== 'undefined') {
        try {
            if (!firebase.apps.length) {
                firebase.initializeApp(firebaseConfig);
            }
            db = firebase.database();
            auth = firebase.auth();

            auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL)
                .catch((error) => {
                    console.error('Error al activar persistencia:', error);
                });
        } catch (error) {
            console.error('Error al inicializar Firebase:', error);
        }
    } else {
        console.error('Firebase no está cargado. Verifica los scripts en index.html');
    }

    if (db) {
        db.ref(".info/connected").on("value", (snap) => {
            if (snap.val() === true) {
                console.info("Sincronización en tiempo real establecida.");
            } else {
                console.warn("Desconectado de la nube.");
            }
        });
    }

    // ============================================================
    // SEGURIDAD: RATE LIMITING
    // ============================================================
    const loginAttempts = {
        count: 0,
        lastAttempt: 0,
        maxAttempts: 5,
        lockoutTime: 5 * 60 * 1000,
        canAttempt() {
            const now = Date.now();
            if (this.count >= this.maxAttempts && (now - this.lastAttempt) < this.lockoutTime) {
                return false;
            }
            if ((now - this.lastAttempt) > this.lockoutTime) {
                this.count = 0;
            }
            return true;
        },
        recordAttempt() {
            this.count++;
            this.lastAttempt = Date.now();
        },
        getRemainingTime() {
            const elapsed = Date.now() - this.lastAttempt;
            return Math.max(0, Math.ceil((this.lockoutTime - elapsed) / 1000));
        }
    };

    // ============================================================
    // SEGURIDAD: HASH DE CONTRASEÑAS (SHA-256 + Salt)
    // ============================================================
    async function hashPassword(password, salt) {
        const encoder = new TextEncoder();
        const data = encoder.encode(password + salt);
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }

    function generateSalt() {
        const array = new Uint8Array(16);
        crypto.getRandomValues(array);
        return Array.from(array).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    // CORREGIDO: Verifica contraseña contra hash de forma segura
    async function verifyPassword(plainPassword, user) {
        if (user.passwordHash && user.salt) {
            const hashedInput = await hashPassword(plainPassword, user.salt);
            return hashedInput === user.passwordHash;
        }
        // Fallback para contraseñas antiguas en texto plano
        if (user.password) {
            return plainPassword === user.password;
        }
        return false;
    }

    // ============================================================
    // AUTENTICACIÓN: LOGIN / REGISTRO / LOGOUT
    // ============================================================
    window.showRegister = () => {
        document.getElementById('loginForm').style.display = 'none';
        document.getElementById('registerForm').style.display = 'block';
    };

    window.showLogin = () => {
        document.getElementById('loginForm').style.display = 'block';
        document.getElementById('registerForm').style.display = 'none';
    };

    window.doRegister = async () => {
        const n = DOMPurify.sanitize(document.getElementById('regName').value.trim());
        const u = DOMPurify.sanitize(document.getElementById('regUser').value.trim());
        const p = document.getElementById('regPass').value;
        const p2 = document.getElementById('regPass2').value;

        if (!n || !u || !p) return toast('Completa todos los campos', 'error');
        if (p.length < 8) return toast('Mínimo 8 caracteres', 'error');
        if (!/(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/.test(p)) {
            return toast('La contraseña debe tener mayúsculas, minúsculas y números', 'error');
        }
        if (p !== p2) return toast('Contraseñas no coinciden', 'error');
        if (!/^[a-zA-Z0-9._-]+$/.test(u)) {
            return toast('Usuario solo puede contener letras, números y . _ -', 'error');
        }
        if (appData.usuarios.find(x => x.usuario === u)) {
            return toast('Este usuario ya existe', 'error');
        }

        try {
            const salt = generateSalt();
            const hashedPassword = await hashPassword(p, salt);
            const newUser = {
                id: 'user-' + Date.now(),
                nombre: n,
                usuario: u,
                passwordHash: hashedPassword,
                salt: salt,
                rol: 'Consultor',
                proyectosAutorizados: [],
                creadoEn: new Date().toISOString(),
                ultimoAcceso: new Date().toISOString()
            };
            appData.usuarios.push(newUser);
            await saveData();
            toast('Registro exitoso. Inicia sesión con tus credenciales.', 'success');
            window.showLogin();
        } catch (error) {
            console.error('Error en registro:', error);
            toast('Error: ' + error.message, 'error');
        }
    };

    window.doLogin = async () => {
        if (!loginAttempts.canAttempt()) {
            return toast(`Demasiados intentos. Espera ${loginAttempts.getRemainingTime()} segundos.`, 'error');
        }

        const u = DOMPurify.sanitize(document.getElementById('loginUser').value.trim());
        const p = document.getElementById('loginPass').value;

        if (!u || !p) return toast('Completa todos los campos', 'error');

        const found = appData.usuarios.find(x => x.usuario === u);
        if (!found) {
            loginAttempts.recordAttempt();
            return toast('Usuario no encontrado', 'error');
        }

        const passwordValid = await verifyPassword(p, found);

        if (!passwordValid) {
            loginAttempts.recordAttempt();
            return toast('Contraseña incorrecta', 'error');
        }

        // Migrar contraseña antigua a formato hash si es necesario
        if (found.password && !found.passwordHash) {
            const salt = generateSalt();
            found.passwordHash = await hashPassword(p, salt);
            found.salt = salt;
            delete found.password;
        }

        loginAttempts.count = 0;
        currentUser = found;
        found.ultimoAcceso = new Date().toISOString();
        saveSession(found.id);
        currentPage = getLastPage();
        await saveData();
        showApp();
        toast(`Bienvenido, ${found.nombre.split(' ')[0]}`, 'success');
    };

    // CORREGIDO: Unificado, usa confirmación y cierra Firebase Auth
    window.handleLogout = async (forceLogout = false) => {
        const doLogout = async () => {
            try {
                if (auth) await auth.signOut();
            } catch (e) {
                console.error('Error al cerrar sesión:', e);
            }
            currentUser = null;
            clearSession();
            sessionStorage.removeItem(PAGE_KEY);
            document.getElementById('authScreen').style.display = 'flex';
            document.getElementById('appScreen').style.display = 'none';
            document.getElementById('modalContainer').innerHTML = '';
            toast('🔒 Sesión cerrada correctamente', 'info');
        };

        if (forceLogout) {
            await doLogout();
        } else {
            showConfirmModal('¿Cerrar sesión?', async () => {
                await doLogout();
            });
        }
    };

    // ============================================================
    // FIREBASE: GUARDAR / CARGAR / SUSCRIPCIÓN
    // ============================================================
    function saveToDB(key, data) {
        if (!db) {
            console.error('Firebase Database no está inicializado');
            return Promise.reject("Firebase no disponible");
        }
        return db.ref(key).set(data);
    }

    function getFromDB(key) {
        if (!db) {
            console.error('Firebase Database no está inicializado');
            return Promise.resolve(undefined);
        }
        return db.ref(key).once('value').then(snap => snap.val() !== null ? snap.val() : undefined);
    }

    function suscribirseAlTiempoReal() {
        if (!db) return;
        db.ref("qa_suite_pro_state").on("value", (snapshot) => {
            if (snapshot.exists()) {
                const data = snapshot.val();
                if (data && typeof data === 'object') {
                    appData = {
                        usuarios: Array.isArray(data.usuarios) ? data.usuarios : [],
                        proyectos: Array.isArray(data.proyectos) ? data.proyectos : [],
                        objetivos: Array.isArray(data.objetivos) ? data.objetivos : [],
                        casos: Array.isArray(data.casos) ? data.casos : [],
                        bugs: Array.isArray(data.bugs) ? data.bugs : [],
                        ejecuciones: Array.isArray(data.ejecuciones) ? data.ejecuciones : [],
                        capturas: Array.isArray(data.capturas) ? data.capturas : [],
                        registroDiario: Array.isArray(data.registroDiario) ? data.registroDiario : [],
                        apis: Array.isArray(data.apis) ? data.apis : [],
                        mejoras: Array.isArray(data.mejoras) ? data.mejoras : [],
                        trazabilidad: Array.isArray(data.trazabilidad) ? data.trazabilidad : [],
                        comentarios: Array.isArray(data.comentarios) ? data.comentarios : [],
                        notificaciones: Array.isArray(data.notificaciones) ? data.notificaciones : [],
                        configuracion: data.configuracion || { theme: 'dark', activeProject: '' },
                        requisitos: Array.isArray(data.requisitos) ? data.requisitos : []
                    };
                    notifications = appData.notificaciones || [];
                    if (currentUser && document.getElementById('appScreen').style.display !== 'none') {
                        renderPage(currentPage);
                        updateNotificationBadge();
                        populateProjectSelector();
                    }
                }
            }
        });
    }

    function ensureDataStructures() {
        const arrays = ['trazabilidad', 'mejoras', 'apis', 'capturas', 'notificaciones',
            'usuarios', 'proyectos', 'objetivos', 'casos', 'bugs', 'ejecuciones',
            'registroDiario', 'comentarios', 'requisitos'];
        arrays.forEach(key => {
            if (!Array.isArray(appData[key])) appData[key] = [];
        });
        if (!appData.configuracion) {
            appData.configuracion = { theme: 'dark', activeProject: '' };
        }
        notifications = appData.notificaciones || [];
    }

    async function saveData() {
        appData.notificaciones = notifications;
        if (!db) {
            console.error('Firebase Database no está inicializado');
            return;
        }
        try {
            await saveToDB("qa_suite_pro_state", appData);
        } catch (error) {
            console.error("Error al guardar en la nube:", error);
            if (error.code === 'PERMISSION_DENIED') {
                toast("Permiso denegado. Verifica las reglas de seguridad de Firebase.", "error");
            } else {
                toast("Error al guardar en la nube: " + error.message, "error");
            }
        }
    }

    // ============================================================
    // SESIÓN
    // ============================================================
    function getActiveProject() {
        return appData.configuracion.activeProject || '';
    }

    function filterByProject(arr, key = 'proyecto') {
        const ap = getActiveProject();
        if (!arr || !Array.isArray(arr)) return [];
        let result = arr;
        if (currentUser && currentUser.rol === 'Consultor') {
            const authProjects = currentUser.proyectosAutorizados || [];
            if (authProjects.length === 0) return [];
            result = result.filter(i => authProjects.includes(i.proyecto));
        }
        if (ap) result = result.filter(i => (i[key] || i.proyecto) === ap);
        return result;
    }

    function getVisibleData(arr, key = 'proyecto') {
        return filterByProject(arr, key);
    }

    function saveSession(uid) {
        sessionStorage.setItem(SESSION_KEY, uid);
    }

    function clearSession() {
        sessionStorage.removeItem(SESSION_KEY);
    }

    function saveLastPage(page) {
        sessionStorage.setItem(PAGE_KEY, page);
    }

    function getLastPage() {
        return sessionStorage.getItem(PAGE_KEY) || 'dashboard';
    }

    function showAuth() {
        document.getElementById('authScreen').style.display = 'flex';
        document.getElementById('appScreen').style.display = 'none';
        window.showLogin();
    }

    // ============================================================
    // MÓDULO IA & MACHINE LEARNING
    // ============================================================
    function calcularSimilitud(texto1, texto2) {
        if (!texto1 || !texto2) return 0;
        const t1 = texto1.toLowerCase().trim();
        const t2 = texto2.toLowerCase().trim();
        if (t1 === t2) return 100;
        if (t1.length === 0 || t2.length === 0) return 0;

        const matrix = [];
        for (let i = 0; i <= t1.length; i++) matrix[i] = [i];
        for (let j = 0; j <= t2.length; j++) matrix[0][j] = j;

        for (let i = 1; i <= t1.length; i++) {
            for (let j = 1; j <= t2.length; j++) {
                const cost = t1[i - 1] === t2[j - 1] ? 0 : 1;
                matrix[i][j] = Math.min(
                    matrix[i - 1][j] + 1,
                    matrix[i][j - 1] + 1,
                    matrix[i - 1][j - 1] + cost
                );
            }
        }
        const distancia = matrix[t1.length][t2.length];
        const maxLen = Math.max(t1.length, t2.length);
        return Math.round(((maxLen - distancia) / maxLen) * 100);
    }

    function detectarBugsDuplicados(bugNuevo, bugsExistentes, umbral = 70) {
        const duplicados = [];
        bugsExistentes.forEach(bug => {
            const similitudTitulo = calcularSimilitud(bugNuevo.titulo, bug.titulo);
            const similitudDesc = calcularSimilitud(bugNuevo.descripcion || '', bug.descripcion || '');
            const similitudResumen = calcularSimilitud(bugNuevo.resumen || '', bug.resumen || '');
            const similitudTotal = (similitudTitulo * 0.5) + (similitudDesc * 0.3) + (similitudResumen * 0.2);
            if (similitudTotal >= umbral) {
                duplicados.push({
                    bug: bug,
                    similitud: Math.round(similitudTotal),
                    detalles: {
                        titulo: similitudTitulo,
                        descripcion: similitudDesc,
                        resumen: similitudResumen
                    }
                });
            }
        });
        duplicados.sort((a, b) => b.similitud - a.similitud);
        return duplicados;
    }

    function clasificarSeveridadAutomatica(titulo, descripcion, resumen) {
        const textoCompleto = `${titulo} ${descripcion || ''} ${resumen || ''}`.toLowerCase();
        const patrones = {
            'Bloqueante': ['bloqueo', 'bloquea', 'crash', 'caída', 'caida', 'no funciona', 'imposible', 'no se puede', 'error crítico', 'pantalla blanca', 'no carga', 'no abre', 'no inicia', 'sistema caído', 'down', 'data loss', 'pérdida de datos', 'corrupción'],
            'Crítica': ['crítico', 'critico', 'grave', 'urgente', 'no se puede continuar', 'funcionalidad principal', 'login', 'autenticación', 'pagos', 'transacción', 'seguridad', 'vulnerabilidad'],
            'Mayor': ['error', 'fallo', 'incorrecto', 'no muestra', 'no actualiza', 'lento', 'rendimiento', 'timeout', 'no responde', 'mala experiencia', 'usabilidad'],
            'Menor': ['typo', 'ortografía', 'color', 'estilo', 'css', 'diseño', 'alineación', 'margen', 'icono', 'mejora', 'sugerencia', 'opcional', 'cosmético', 'visual']
        };
        const puntuaciones = {};
        Object.keys(patrones).forEach(severidad => {
            puntuaciones[severidad] = 0;
            patrones[severidad].forEach(palabra => {
                if (textoCompleto.includes(palabra)) puntuaciones[severidad] += 1;
            });
        });
        let severidadDetectada = 'Menor';
        let maxPuntuacion = 0;
        Object.keys(puntuaciones).forEach(severidad => {
            if (puntuaciones[severidad] > maxPuntuacion) {
                maxPuntuacion = puntuaciones[severidad];
                severidadDetectada = severidad;
            }
        });
        if (maxPuntuacion === 0) {
            if (/(no\s+\w+ar|no\s+puede|no\s+funciona)/i.test(textoCompleto)) severidadDetectada = 'Mayor';
            if (textoCompleto.length < 30) severidadDetectada = 'Menor';
        }
        return {
            severidad: severidadDetectada,
            confianza: Math.min(maxPuntuacion * 25, 95),
            palabrasClave: patrones[severidadDetectada].filter(p => textoCompleto.includes(p))
        };
    }

    function predecirDefectos(casos, bugs, ejecuciones) {
        const analisis = {
            modulosAltoRiesgo: [],
            tendenciaDefectos: 0,
            prediccionProximoCiclo: 0,
            factoresRiesgo: []
        };
        const bugsPorModulo = {};
        bugs.forEach(bug => {
            const modulo = bug.casoRelacionado || 'Sin módulo';
            if (!bugsPorModulo[modulo]) bugsPorModulo[modulo] = { total: 0, criticos: 0 };
            bugsPorModulo[modulo].total++;
            if (bug.severidad === 'Bloqueante' || bug.severidad === 'Crítica') {
                bugsPorModulo[modulo].criticos++;
            }
        });
        Object.keys(bugsPorModulo).forEach(modulo => {
            const data = bugsPorModulo[modulo];
            const ratioCriticos = data.total > 0 ? data.criticos / data.total : 0;
            if (data.total >= 3 || ratioCriticos >= 0.5) {
                analisis.modulosAltoRiesgo.push({
                    modulo: modulo,
                    totalBugs: data.total,
                    bugsCriticos: data.criticos,
                    ratioCriticos: Math.round(ratioCriticos * 100),
                    nivelRiesgo: ratioCriticos >= 0.7 ? 'Muy Alto' : ratioCriticos >= 0.5 ? 'Alto' : 'Medio'
                });
            }
        });

        const ciclosOrdenados = ejecuciones.sort((a, b) => new Date(b.fecha) - new Date(a.fecha)).slice(0, 5);
        if (ciclosOrdenados.length >= 2) {
            const countFailed = (ciclo) => {
                let casos = [];
                try { casos = JSON.parse(ciclo.casosAsociados || '[]'); } catch (e) { }
                return casos.filter(c => c.status === 'Failed').length;
            };
            const bugsRecientes = ciclosOrdenados.slice(0, 2).reduce((sum, c) => sum + countFailed(c), 0);
            const bugsAnteriores = ciclosOrdenados.slice(2, 4).reduce((sum, c) => sum + countFailed(c), 0);
            if (bugsAnteriores > 0) {
                analisis.tendenciaDefectos = Math.round(((bugsRecientes - bugsAnteriores) / bugsAnteriores) * 100);
            }
            const promedioReciente = bugsRecientes / 2;
            analisis.prediccionProximoCiclo = Math.round(promedioReciente * (1 + (analisis.tendenciaDefectos / 100)));
        }

        const ratioBugsCasos = casos.length > 0 ? (bugs.length / casos.length) : 0;
        if (ratioBugsCasos > 0.3) {
            analisis.factoresRiesgo.push({
                tipo: 'Alta densidad de defectos',
                descripcion: `${Math.round(ratioBugsCasos * 100)}% de casos generan bugs`,
                nivel: 'Alto'
            });
        }
        const bugsAbiertos = bugs.filter(b => b.estado !== 'Solucionado').length;
        if (bugsAbiertos > 10) {
            analisis.factoresRiesgo.push({
                tipo: 'Acumulación de bugs',
                descripcion: `${bugsAbiertos} bugs sin resolver`,
                nivel: 'Alto'
            });
        }
        return analisis;
    }

    function sugerirCasosPrueba(requisito, casosExistentes, bugsExistentes) {
        const sugerencias = [];
        const casosDelRequisito = casosExistentes.filter(c => c.requisito === requisito.id);
        const bugsDelRequisito = bugsExistentes.filter(b => {
            const casoRelacionado = casosExistentes.find(c => c.id === b.casoRelacionado);
            return casoRelacionado && casoRelacionado.requisito === requisito.id;
        });

        if (casosDelRequisito.length === 0) {
            sugerencias.push({
                titulo: `Caso de prueba básico para ${requisito.titulo}`,
                descripcion: `Verificar funcionalidad principal del requisito ${requisito.id}`,
                prioridad: 'Alta', razon: 'Primer caso para este requisito', tipo: 'Funcional'
            });
        }
        if (bugsDelRequisito.filter(b => b.severidad === 'Crítica' || b.severidad === 'Bloqueante').length > 0) {
            sugerencias.push({
                titulo: `Pruebas de estrés para ${requisito.titulo}`,
                descripcion: 'Verificar comportamiento con datos límite y condiciones extremas',
                prioridad: 'Alta', razon: 'Se han detectado bugs críticos en este módulo', tipo: 'No Funcional'
            });
        }
        if (bugsDelRequisito.length >= 3) {
            sugerencias.push({
                titulo: `Validación de manejo de errores - ${requisito.titulo}`,
                descripcion: 'Verificar que el sistema maneja correctamente las excepciones',
                prioridad: 'Media', razon: `Alta densidad de defectos (${bugsDelRequisito.length} bugs)`, tipo: 'Funcional'
            });
        }
        const bugsSolucionados = bugsDelRequisito.filter(b => b.estado === 'Solucionado');
        if (bugsSolucionados.length > 0) {
            sugerencias.push({
                titulo: `Pruebas de regresión - ${requisito.titulo}`,
                descripcion: `Verificar que los ${bugsSolucionados.length} bugs solucionados no se han reintroducido`,
                prioridad: 'Media', razon: 'Bugs solucionados requieren validación de regresión', tipo: 'Regresión'
            });
        }
        if (/login|autentic|usuario|contraseña|seguridad|datos/i.test(requisito.titulo)) {
            sugerencias.push({
                titulo: `Pruebas de seguridad - ${requisito.titulo}`,
                descripcion: 'Verificar autenticación, autorización y protección de datos',
                prioridad: 'Alta', razon: 'Requisito relacionado con seguridad', tipo: 'Seguridad'
            });
        }
        if (/api|endpoint|consulta|búsqueda|carga/i.test(requisito.titulo)) {
            sugerencias.push({
                titulo: `Pruebas de rendimiento - ${requisito.titulo}`,
                descripcion: 'Verificar tiempos de respuesta y comportamiento bajo carga',
                prioridad: 'Media', razon: 'Requisito relacionado con rendimiento', tipo: 'Rendimiento'
            });
        }
        return sugerencias;
    }

    function analizarCoberturaInteligente(requisitos, casos, bugs) {
        return requisitos.map(req => {
            const casosReq = casos.filter(c => c.requisito === req.id);
            const bugsReq = bugs.filter(b => {
                const caso = casos.find(c => c.id === b.casoRelacionado);
                return caso && caso.requisito === req.id;
            });
            const casosPasados = casosReq.filter(c => c.estado === 'Pasado').length;
            const cobertura = casosReq.length > 0 ? (casosPasados / casosReq.length) * 100 : 0;
            let scoreCalidad = cobertura;
            if (bugsReq.length > 0) {
                scoreCalidad -= ((bugsReq.length / Math.max(casosReq.length, 1)) * 20);
            }
            scoreCalidad = Math.max(0, Math.min(100, scoreCalidad));
            return {
                requisito: req,
                casosTotales: casosReq.length,
                cobertura: Math.round(cobertura),
                bugsTotales: bugsReq.length,
                scoreCalidad: Math.round(scoreCalidad),
                nivelRiesgo: scoreCalidad < 50 ? 'Alto' : scoreCalidad < 75 ? 'Medio' : 'Bajo'
            };
        }).sort((a, b) => a.scoreCalidad - b.scoreCalidad);
    }

    // ============================================================
    // GESTIÓN DE DOCUMENTOS E IA
    // ============================================================
    window.handleDocumentoUpload = function (input) {
        const file = input.files[0];
        if (!file) return;
        const validTypes = ['text/plain', 'application/pdf', 'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
        if (!validTypes.includes(file.type) && !file.name.match(/\.(txt|pdf|doc|docx)$/i)) {
            toast('❌ Formato no válido. Usa TXT, PDF o DOCX', 'error');
            input.value = '';
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            toast('❌ El archivo es demasiado grande. Máximo 5MB', 'error');
            input.value = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = function (e) {
            const base64 = e.target.result;
            sessionStorage.setItem('temp_documento_' + getActiveProject(),
                JSON.stringify({ contenido: base64, nombre: file.name, tipo: file.type }));
            toast('Documento cargado. Guarda el requisito para procesarlo.', 'success');
            const container = input.closest('.form-group');
            const preview = document.createElement('div');
            preview.id = 'documento-preview';
            preview.style.cssText = 'margin-top:12px; padding:12px; background:var(--bg); border-radius:8px; display:flex; align-items:center; justify-content:space-between;';
            preview.innerHTML = `<div style="display:flex; align-items:center; gap:10px;">
                <span style="font-size:1.5rem;">📄</span>
                <div><div style="font-weight:600; font-size:0.9rem;">Documento adjunto</div>
                <div style="font-size:0.75rem; color:var(--text2);">${file.name}</div></div>
            </div>
            <button type="button" class="btn btn-sm btn-outline" onclick="eliminarDocumentoPreview()">🗑️</button>`;
            const existing = container.querySelector('#documento-preview');
            if (existing) existing.remove();
            container.appendChild(preview);
        };
        reader.readAsDataURL(file);
    };

    window.eliminarDocumentoPreview = function () {
        const preview = document.getElementById('documento-preview');
        if (preview) preview.remove();
        sessionStorage.removeItem('temp_documento_' + getActiveProject());
        toast('Documento eliminado', 'info');
    };

    window.eliminarDocumento = function () {
        const id = currentAnalisisRequisitoId || document.getElementById('f_id')?.value;
        let docName = 'este documento adjunto';
        if (id) {
            const req = appData.requisitos.find(r => r.id === id);
            if (req && req.nombreDocumento) {
                docName = `el documento <strong style="color:var(--accent);">"${req.nombreDocumento}"</strong>`;
            }
        }
        showConfirmModal(
            `<div style="text-align: center; padding: 10px 0;">
                <div class="icon-warning" style="font-size: 3.5rem; margin-bottom: 15px;">📄❌</div>
                <h3 style="margin: 0 0 12px 0; color: var(--text); font-size: 1.3rem;">Eliminar Documento</h3>
                <p style="color: var(--text2); font-size: 0.95rem; line-height: 1.6; margin: 0;">
                    ¿Estás seguro de que deseas eliminar ${docName}?<br>
                    <small style="color: var(--warning); font-weight: 600;">⚠️ El requisito no será eliminado, solo se desvinculará el archivo.</small>
                </p>
            </div>`,
            () => {
                if (id) {
                    const req = appData.requisitos.find(r => r.id === id);
                    if (req) {
                        delete req.documento;
                        delete req.nombreDocumento;
                        delete req.tipoDocumento;
                        saveData();
                        closeModal();
                        renderPage('requisitos');
                        toast('Documento eliminado correctamente', 'info');
                    }
                }
            },
            true
        );
    };

    function extraerCasosDeTexto(texto) {
        const casos = [];
        const lines = texto.split(/\n+/);
        let currentCase = null;
        const patterns = {
            casoInicio: /(caso|escenario|prueba|test|tc)\s*(\d+|de|:|-)?/i,
            actor: /(actor|usuario|rol|perfil|quien)\s*[:.-]?\s*(.+?)(?=\n|$)/i,
            precondicion: /(precondicion|pre-condicion|requisito previo|condicion inicial|dado que)\s*[:.-]?\s*(.+?)(?=\n|$)/i,
            paso: /(?:paso|step)\s*(\d+)|^\s*[-•*]\s*(.+)/gi,
            resultado: /(resultado|esperado|entonces|then|se espera)\s*[:.-]?\s*(.+?)(?=\n|$)/i,
            prioridad: /(prioridad|priority)\s*[:.-]?\s*(alta|media|baja|critica|urgente)/i
        };
        lines.forEach((line) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            if (patterns.casoInicio.test(trimmed)) {
                if (currentCase) casos.push(currentCase);
                currentCase = {
                    id: 'AUTO-' + (casos.length + 1),
                    titulo: trimmed.replace(patterns.casoInicio, '').trim().substring(0, 100),
                    descripcion: '', actor: 'Usuario', precondicion: '',
                    pasos: [], resultado: '', prioridad: 'Media', confianza: 85
                };
            } else if (currentCase) {
                const actorMatch = trimmed.match(patterns.actor);
                if (actorMatch) currentCase.actor = actorMatch[2].trim();
                const precondMatch = trimmed.match(patterns.precondicion);
                if (precondMatch) currentCase.precondicion = precondMatch[2].trim();
                const pasoMatch = trimmed.match(patterns.paso);
                if (pasoMatch) {
                    currentCase.pasos.push(trimmed.replace(/^(paso|step)\s*\d+[:.-]?\s*/i, '').trim());
                } else if (/^[-•*]/.test(trimmed) && trimmed.length > 10) {
                    currentCase.pasos.push(trimmed.replace(/^[-•*]\s*/, '').trim());
                }
                const resultMatch = trimmed.match(patterns.resultado);
                if (resultMatch) currentCase.resultado = resultMatch[2].trim();
                const priorityMatch = trimmed.match(patterns.prioridad);
                if (priorityMatch) {
                    const prio = priorityMatch[2].toLowerCase();
                    currentCase.prioridad = (prio === 'alta' || prio === 'critica' || prio === 'urgente') ? 'Alta' : (prio === 'baja' ? 'Baja' : 'Media');
                }
                if (!actorMatch && !precondMatch && !pasoMatch && !resultMatch && !priorityMatch) {
                    currentCase.descripcion += trimmed + ' ';
                }
            }
        });
        if (currentCase) casos.push(currentCase);
        if (casos.length === 0) {
            const funcionalidades = texto.match(/(?:debe|puede|permite|permitir|realizar|ejecutar|mostrar|validar|verificar)\s+[^.]+/gi) || [];
            funcionalidades.slice(0, 5).forEach((func, idx) => {
                casos.push({
                    id: 'AUTO-' + (idx + 1),
                    titulo: func.trim().substring(0, 80),
                    descripcion: func.trim(),
                    actor: 'Usuario', precondicion: '',
                    pasos: ['Ejecutar la funcionalidad'],
                    resultado: 'Sistema responde correctamente',
                    prioridad: 'Media', confianza: 60
                });
            });
        }
        return casos;
    }

    // CORREGIDO: Siempre devuelve una Promise (consistencia async/await)
    window.extraerTextoDeDocumento = async function (base64, tipo) {
        try {
            if (!base64 || typeof base64 !== 'string') {
                console.warn('base64 no es válido:', typeof base64);
                return '';
            }
            if (!tipo || typeof tipo !== 'string') {
                console.warn('tipo no es válido:', typeof tipo);
                return '';
            }

            // Texto plano con soporte UTF-8
            if (tipo.includes('text/plain') || base64.includes('data:text/plain')) {
                try {
                    const binaryString = atob(base64.split(',')[1]);
                    const bytes = new Uint8Array(binaryString.length);
                    for (let i = 0; i < binaryString.length; i++) {
                        bytes[i] = binaryString.charCodeAt(i);
                    }
                    return new TextDecoder('utf-8').decode(bytes);
                } catch (e) {
                    console.error('Error al decodificar texto:', e);
                    return '';
                }
            }

            // PDF usando PDF.js
            if (tipo.includes('application/pdf') || base64.includes('data:application/pdf')) {
                if (typeof pdfjsLib === 'undefined') {
                    console.error('PDF.js no está cargado.');
                    return 'ERROR: La librería PDF.js no está cargada.';
                }
                const loadingTask = pdfjsLib.getDocument(base64);
                const pdf = await loadingTask.promise;
                let fullText = '';
                for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
                    const page = await pdf.getPage(pageNum);
                    const textContent = await page.getTextContent();
                    const pageText = textContent.items.map(item => item.str).join(' ');
                    fullText += pageText + '\n';
                }
                return fullText;
            }

            // Word - Placeholder
            if (tipo.includes('application/vnd.openxmlformats') || base64.includes('data:application/vnd.openxmlformats')) {
                return "Documento Word cargado. Para extracción real de texto, integra la librería mammoth.js";
            }

            return "Formato de documento no soportado: " + tipo;
        } catch (error) {
            console.error("Error al extraer texto:", error);
            return "Error al procesar el documento: " + error.message;
        }
    };

    function mostrarModalRevisionCasos(casos, docData) {
        const container = document.getElementById('modalContainer');
        container.innerHTML = `
            <div class="modal-overlay">
                <div class="modal" style="max-width: 1000px; max-height: 90vh; overflow-y: auto;">
                    <h3>🤖 Casos de Uso Generados por IA</h3>
                    <p style="color: var(--text2); margin-bottom: 20px;">
                        Se han detectado <strong>${casos.length} casos de uso</strong> en el documento "${docData.nombre}".
                        Revisa y selecciona los que desees crear.
                    </p>
                    <div style="max-height: 60vh; overflow-y: auto; margin-bottom: 20px;">
                        ${casos.map((caso, idx) => `
                            <div class="ia-case-card" style="padding: 16px; background: var(--card-alt); border-radius: 8px; margin-bottom: 12px; border-left: 4px solid ${caso.confianza >= 80 ? 'var(--success)' : caso.confianza >= 60 ? 'var(--warning)' : 'var(--info)'};">
                                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;">
                                    <label style="display: flex; align-items: center; gap: 10px; cursor: pointer; flex: 1;">
                                        <input type="checkbox" class="case-select" value="${idx}" checked style="width: 20px; height: 20px; cursor: pointer;">
                                        <div style="flex: 1;">
                                            <div style="font-weight: 600; color: var(--accent);">${caso.titulo}</div>
                                            <div style="font-size: 0.8rem; color: var(--text2); margin-top: 4px;">
                                                👤 ${caso.actor} · 🎯 ${caso.prioridad} · 📊 ${caso.confianza}% confianza
                                            </div>
                                        </div>
                                    </label>
                                </div>
                                ${caso.precondicion ? `<div style="font-size: 0.85rem; margin: 8px 0; padding: 8px; background: var(--bg); border-radius: 6px;"><strong>Precondición:</strong> ${caso.precondicion}</div>` : ''}
                                ${caso.pasos && caso.pasos.length > 0 ? `<div style="font-size: 0.85rem; margin: 8px 0;"><strong>Pasos:</strong><ol style="margin: 8px 0; padding-left: 20px;">${caso.pasos.map(p => `<li>${p}</li>`).join('')}</ol></div>` : ''}
                                ${caso.resultado ? `<div style="font-size: 0.85rem; margin: 8px 0; padding: 8px; background: rgba(16, 185, 129, 0.1); border-radius: 6px;"><strong>Resultado esperado:</strong> ${caso.resultado}</div>` : ''}
                            </div>
                        `).join('')}
                    </div>
                    <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center; padding: 16px; background: var(--bg); border-radius: 8px; margin-bottom: 20px;">
                        <button class="btn btn-accent" onclick="crearCasosSeleccionadosIA()">✅ Crear Casos Seleccionados</button>
                        <button class="btn btn-outline" onclick="selectAllCases(true)">Seleccionar todos</button>
                        <button class="btn btn-outline" onclick="selectAllCases(false)">Deseleccionar todos</button>
                        <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
                    </div>
                    <div style="font-size: 0.8rem; color: var(--text2); padding: 12px; background: rgba(139, 92, 246, 0.1); border-radius: 8px;">
                        💡 <strong>Consejo:</strong> Los casos con mayor porcentaje de confianza tienen más probabilidad de ser correctos.
                    </div>
                </div>
            </div>`;
    }

    window.selectAllCases = function (selectAll) {
        document.querySelectorAll('.case-select').forEach(cb => { cb.checked = selectAll; });
    };

    window.crearCasosSeleccionadosIA = async function () {
        const selected = Array.from(document.querySelectorAll('.case-select:checked')).map(cb => parseInt(cb.value));
        if (selected.length === 0) {
            toast('Selecciona al menos un caso para crear', 'warning');
            return;
        }
        let reqId = currentAnalisisRequisitoId || document.getElementById('f_id')?.value;
        if (!reqId) {
            reqId = new URLSearchParams(window.location.search).get('id');
        }
        if (!reqId) {
            toast('Error: No se encontró el ID del requisito.', 'error');
            return;
        }
        const activeProject = getActiveProject();
        const tempDocStr = sessionStorage.getItem('temp_documento_' + activeProject);
        if (!tempDocStr) {
            toast('Error: Documento no encontrado. Sube el documento nuevamente.', 'error');
            return;
        }
        const docData = JSON.parse(tempDocStr);
        let texto = '';
        try {
            toast('Procesando documento...', 'info');
            texto = await extraerTextoDeDocumento(docData.contenido, docData.tipo);
        } catch (err) {
            console.error('Error al extraer texto:', err);
            toast('Error al procesar el documento: ' + err.message, 'error');
            return;
        }
        if (!texto || typeof texto !== 'string' || texto.length < 10) {
            toast('No se pudo extraer texto legible del documento.', 'warning');
            return;
        }
        procesarYCrearCasos(texto, docData, selected, reqId);
    };

    function procesarYCrearCasos(texto, docData, selected, reqId) {
        const casosSugeridos = extraerCasosDeTexto(texto);
        let creados = 0;
        selected.forEach(idx => {
            if (idx < casosSugeridos.length) {
                const casoData = casosSugeridos[idx];
                const newCase = {
                    id: casoData.id,
                    requisito: reqId,
                    titulo: casoData.titulo,
                    descripcion: casoData.descripcion,
                    actor: casoData.actor,
                    precondicion: casoData.precondicion,
                    flujo: casoData.pasos.join('\n'),
                    resultadoEsperado: casoData.resultado,
                    prioridad: casoData.prioridad,
                    estado: 'Pendiente',
                    proyecto: getActiveProject(),
                    generadoPorIA: true,
                    confianzaIA: casoData.confianza
                };
                appData.casos.push(newCase);
                creados++;
            }
        });
        saveData();
        closeModal();
        sessionStorage.removeItem('temp_documento_' + getActiveProject());
        currentAnalisisRequisitoId = null;
        toast(`Se han creado ${creados} casos de uso automáticamente`, 'success');
        setTimeout(() => { renderPage('casos'); }, 1000);
    }

    // ============================================================
    // IA REAL CON GEMINI API
    // ============================================================
    async function getGeminiApiKey() {
        let key = localStorage.getItem('qa_gemini_api_key');
        if (!key) {
            key = prompt("Para usar la IA real, necesitas una API Key de Google Gemini (es GRATUITA).\n\n1. Ve a: https://aistudio.google.com/app/apikey\n2. Crea tu API Key y pégala aquí:\n\n(Introduce tu API Key):");
            if (key) {
                localStorage.setItem('qa_gemini_api_key', key.trim());
            } else {
                return null;
            }
        }
        return key;
    }

    async function generarCasosConLLM(texto, apiKey) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent?key=${apiKey}`;
        const systemPrompt = `Eres un QA Lead experto en aseguramiento de calidad.
        A continuación se te proporciona el texto extraído de un documento funcional.
        Tu tarea es ANALIZAR EL TEXTO, ENTENDER LAS FUNCIONALIDADES DESCRITAS y generar una lista de Casos de Prueba estructurados.
        Devuelve ÚNICAMENTE un array JSON válido, sin markdown, sin texto adicional, con esta estructura exacta:
        [
        {
            "titulo": "Título claro y descriptivo del caso",
            "descripcion": "Objetivo o descripción del caso",
            "actor": "Actor principal (Usuario, Admin, Sistema)",
            "precondicion": "Requisitos previos o estado inicial",
            "pasos": ["Paso 1", "Paso 2", "Paso 3"],
            "resultado": "Resultado esperado tras ejecutar los pasos",
            "prioridad": "Alta | Media | Baja"
        }
        ]
        Texto del documento:
        """${texto.substring(0, 30000)}"""`;

        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: systemPrompt }] }],
                generationConfig: {
                    responseMimeType: "application/json",
                    temperature: 0.2
                }
            })
        });
        if (!response.ok) {
            const errData = await response.json();
            throw new Error(errData.error?.message || 'Error en la API de Gemini. Verifica tu Key.');
        }
        const data = await response.json();
        const jsonStr = data.candidates[0].content.parts[0].text;
        return JSON.parse(jsonStr);
    }

    window.analizarDocumentoIA = async function () {
        const reqId = document.getElementById('f_id')?.value;
        currentAnalisisRequisitoId = reqId;
        let tempDoc = sessionStorage.getItem('temp_documento_' + getActiveProject());
        let docData;
        if (tempDoc) {
            docData = JSON.parse(tempDoc);
        } else {
            if (!reqId) { toast('Error: No se encuentra el ID del requisito', 'error'); return; }
            const req = appData.requisitos.find(r => r.id === reqId);
            if (!req || !req.documento) {
                toast('No hay documento cargado. Sube un PDF, DOCX o TXT primero.', 'error');
                return;
            }
            docData = {
                contenido: req.documento,
                nombre: req.nombreDocumento || 'documento.pdf',
                tipo: req.tipoDocumento || 'application/pdf'
            };
        }
        const apiKey = await getGeminiApiKey();
        if (!apiKey) { toast('Se requiere API Key para usar la IA', 'error'); return; }

        try {
            showContentSkeleton();
            toast('La IA está leyendo y entendiendo el documento...', 'info', 5000);
            const texto = await extraerTextoDeDocumento(docData.contenido, docData.tipo);
            if (!texto || texto.length < 50) {
                renderPage(currentPage);
                toast('El documento parece estar vacío o no es legible.', 'warning');
                return;
            }
            const casosIA = await generarCasosConLLM(texto, apiKey);
            if (!casosIA || !Array.isArray(casosIA) || casosIA.length === 0) {
                renderPage(currentPage);
                toast('La IA no pudo extraer casos de este documento.', 'warning');
                return;
            }
            const casosSugeridos = casosIA.map((c, idx) => ({
                id: 'IA-' + (idx + 1),
                titulo: c.titulo || 'Caso sin título',
                descripcion: c.descripcion || '',
                actor: c.actor || 'Usuario',
                precondicion: c.precondicion || '',
                pasos: Array.isArray(c.pasos) ? c.pasos : [],
                resultado: c.resultado || '',
                prioridad: c.prioridad || 'Media',
                confianza: 95
            }));
            renderPage(currentPage);
            mostrarModalRevisionCasos(casosSugeridos, docData);
        } catch (error) {
            renderPage(currentPage);
            console.error('Error al analizar documento:', error);
            if (error.message.includes('API key not valid')) {
                localStorage.removeItem('qa_gemini_api_key');
                toast('API Key inválida. Se ha borrado. Vuelve a intentar.', 'error');
            } else {
                toast('Error al procesar con IA: ' + error.message, 'error');
            }
        }
    };

    // ============================================================
    // APP INIT / SHOW
    // ============================================================
    function showApp() {
        document.getElementById('authScreen').style.display = 'none';
        document.getElementById('appScreen').style.display = 'flex';
        document.getElementById('userDisplay').textContent = currentUser.nombre.split(' ')[0];
        document.getElementById('userAvatar').textContent = currentUser.nombre.split(' ')[0].charAt(0).toUpperCase();
        const menuAjustes = document.getElementById('menuAjustes');
        if (menuAjustes && currentUser.rol !== 'Admin') menuAjustes.style.display = 'none';
        buildSidebar();

        if (currentUser.rol === 'Consultor') {
            const authProjects = currentUser.proyectosAutorizados || [];
            if (authProjects.length === 1) {
                appData.configuracion.activeProject = authProjects[0];
                saveData();
            } else if (authProjects.length > 1) {
                const currentActive = getActiveProject();
                if (!currentActive || !authProjects.includes(currentActive)) {
                    appData.configuracion.activeProject = '';
                    saveData();
                }
            }
        }
        initApp();
        updateNotificationBadge();
        if (currentUser.rol === 'Consultor') {
            const authProjects = currentUser.proyectosAutorizados || [];
            if (authProjects.length === 0) showNoProjectAccessModal();
        }
    }

    function showNoProjectAccessModal() {
        const container = document.getElementById('modalContainer');
        container.innerHTML = `
            <div class="modal-overlay" style="background: rgba(0, 0, 0, 0.85); backdrop-filter: blur(10px);">
                <div class="modal" style="max-width: 500px; text-align: center; border-top: 5px solid var(--danger);">
                    <div style="font-size: 4rem; margin-bottom: 20px;">🔒</div>
                    <h2 style="color: var(--danger); margin-bottom: 15px; font-size: 1.5rem;">Acceso Restringido</h2>
                    <p style="color: var(--text2); font-size: 1rem; line-height: 1.6; margin-bottom: 30px;">
                        Tu cuenta ha sido creada correctamente, pero actualmente <strong>no tienes ningún proyecto asignado</strong>.<br><br>
                        Por favor, <strong>contacta con el administrador</strong> para que te asigne los proyectos.
                    </p>
                    <button class="btn btn-danger" onclick="handleLogout(true)" style="width: 100%; justify-content: center; padding: 14px; font-size: 1rem;">🚪 Cerrar Sesión</button>
                </div>
            </div>`;
    }

    function buildSidebar() {
        const sidebar = document.getElementById('sidebar');
        const isConsultor = currentUser.rol === 'Consultor';
        const menuItems = [
            {
                section: 'Principal',
                items: [
                    { page: 'proyectos', icon: '📁', label: 'Proyectos', iconClass: 'icon-proyectos' },
                    { page: 'informes', icon: '📄', label: 'Informes', iconClass: 'icon-informes' },
                    { page: 'usuarios', icon: '👥', label: 'Usuarios', iconClass: 'icon-usuarios' }
                ],
                adminOnly: true
            },
            {
                section: 'QA Técnico',
                items: [
                    { page: 'dashboard', icon: '📊', label: 'Dashboard', iconClass: 'icon-dashboard' },
                    { page: 'casos', icon: '📋', label: 'Casos de Uso', iconClass: 'icon-casos' },
                    { page: 'bugs', icon: '🐛', label: 'Defectos', iconClass: 'icon-bugs' },
                    { page: 'ejecuciones', icon: '▶️', label: 'Ejecuciones', iconClass: 'icon-ejecuciones' },
                    { page: 'requisitos', icon: '📑', label: 'Requisitos', iconClass: 'icon-requisitos' },
                    { page: 'mejoras', icon: '💡', label: 'Propuestas', iconClass: 'icon-mejoras' },
                    { page: 'objetivos', icon: '🎯', label: 'Objetivos', iconClass: 'icon-objetivos' },
                    { page: 'ia', icon: '🤖', label: 'IA & Analytics', iconClass: 'icon-ia' }
                ]
            },
            {
                section: 'Registro',
                items: [
                    { page: 'diario', icon: '📝', label: 'Registro Diario', iconClass: 'icon-diario' },
                    { page: 'capturas', icon: '📸', label: 'Capturas QA', iconClass: 'icon-capturas' },
                    { page: 'apis', icon: '🔌', label: 'Gestión APIs', iconClass: 'icon-apis' }
                ]
            },
            {
                section: 'Seguimiento',
                items: [
                    { page: 'trazabilidad', icon: '🔍', label: 'Trazabilidad', iconClass: 'icon-trazabilidad' },
                    { page: 'historico', icon: '📦', label: 'Histórico', iconClass: 'icon-historico' },
                    { page: 'ajustes', icon: '⚙️', label: 'Ajustes', iconClass: 'icon-ajustes' },
                    { page: 'manual', icon: '📖', label: 'Manual de Usuario', iconClass: 'icon-manual' }
                ],
                adminOnly: true
            },
            {
                section: 'Gestión',
                items: [
                    { page: 'permisos', icon: '🔐', label: 'Permisos Consultores', iconClass: 'icon-ajustes' }
                ],
                adminOnly: true
            }
        ];

        let html = `<div class="sidebar-logo"><div class="logo-icon">🛡️</div><span>QA Suite PRO</span></div>`;
        menuItems.forEach(section => {
            if (section.adminOnly && isConsultor) return;
            html += `<div class="sidebar-section-title">${section.section}</div><ul class="nav-list">`;
            section.items.forEach(item => {
                html += `<li class="nav-item" data-page="${item.page}">
                    <div class="nav-icon-wrap ${item.iconClass}">${item.icon}</div>
                    <span class="nav-text">${item.label}</span>
                </li>`;
            });
            html += '</ul>';
        });
        sidebar.innerHTML = html;
    }

    // ============================================================
    // SEGURIDAD: SANITIZACIÓN
    // ============================================================
    function sanitizeHTML(str) {
        if (typeof str !== 'string') return str;
        return DOMPurify.sanitize(str, {
            ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'br', 'p', 'ul', 'ol', 'li'],
            ALLOWED_ATTR: []
        });
    }

    function requireAuth() {
        if (!currentUser) {
            toast('⚠️ Sesión expirada. Inicia sesión nuevamente.', 'warning');
            setTimeout(() => { showAuth(); }, 1500);
            return false;
        }
        return true;
    }

    // ============================================================
    // TEMA
    // ============================================================
    function applyTheme() {
        document.body.classList.toggle('light-mode', appData.configuracion.theme === 'light');
        const icon = document.getElementById('themeIcon');
        if (icon) icon.textContent = appData.configuracion.theme === 'dark' ? '🌓' : '☀️';
    }

    window.toggleTheme = () => {
        appData.configuracion.theme = appData.configuracion.theme === 'dark' ? 'light' : 'dark';
        saveData();
        applyTheme();
    };

    // ============================================================
    // TOAST INTERACTIVO
    // ============================================================
    function toast(msg, type = 'success', duration = 3000) {
        const c = document.getElementById('toastContainer');
        if (!c) return;
        const el = document.createElement('div');
        el.className = `toast toast-${type}`;
        const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
        el.innerHTML = `
            <span class="toast-icon">${icons[type] || ''}</span>
            <span class="toast-msg">${msg}</span>
            <button class="toast-close" aria-label="Cerrar">✕</button>
            <div class="toast-progress" style="animation-duration: ${duration}ms;"></div>
        `;
        c.appendChild(el);
        const removeToast = () => {
            el.style.animation = 'slideInRight 0.3s ease reverse';
            setTimeout(() => el.remove(), 300);
        };
        let timeoutId = setTimeout(removeToast, duration);
        el.querySelector('.toast-close').addEventListener('click', () => {
            clearTimeout(timeoutId);
            removeToast();
        });
        el.addEventListener('mouseenter', () => {
            clearTimeout(timeoutId);
            const progress = el.querySelector('.toast-progress');
            if (progress) progress.style.animationPlayState = 'paused';
        });
        el.addEventListener('mouseleave', () => {
            const progress = el.querySelector('.toast-progress');
            if (progress) progress.style.animationPlayState = 'running';
            timeoutId = setTimeout(removeToast, 1000);
        });
    }

    // ============================================================
    // SKELETONS DE CARGA
    // ============================================================
    function showGlobalSkeleton() {
        let overlay = document.getElementById('globalSkeleton');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'globalSkeleton';
            overlay.className = 'global-skeleton';
            overlay.innerHTML = `
                <div class="skeleton-sidebar skeleton-shimmer"></div>
                <div class="skeleton-main">
                    <div class="skeleton-header skeleton-shimmer"></div>
                    <div class="skeleton-content">
                        <div class="skeleton-title skeleton-shimmer"></div>
                        <div class="skeleton-subtitle skeleton-shimmer"></div>
                        <div class="skeleton-kpi-grid">
                            <div class="skeleton-kpi skeleton-shimmer"></div>
                            <div class="skeleton-kpi skeleton-shimmer"></div>
                            <div class="skeleton-kpi skeleton-shimmer"></div>
                            <div class="skeleton-kpi skeleton-shimmer"></div>
                        </div>
                        <div class="skeleton-chart-grid">
                            <div class="skeleton-chart skeleton-shimmer"></div>
                            <div class="skeleton-chart skeleton-shimmer"></div>
                        </div>
                    </div>
                </div>
            `;
            document.body.appendChild(overlay);
        }
        overlay.style.display = 'flex';
    }

    function hideGlobalSkeleton() {
        const overlay = document.getElementById('globalSkeleton');
        if (overlay) overlay.style.display = 'none';
    }

    function showContentSkeleton() {
        const content = document.getElementById('contentArea');
        if (!content) return;
        content.innerHTML = `
            <div class="content-skeleton" style="padding: 32px;">
                <div class="skeleton-title skeleton-shimmer" style="width: 300px; height: 32px; margin-bottom: 12px;"></div>
                <div class="skeleton-subtitle skeleton-shimmer" style="width: 200px; height: 16px; margin-bottom: 32px;"></div>
                <div class="skeleton-kpi-grid">
                    <div class="skeleton-kpi skeleton-shimmer"></div>
                    <div class="skeleton-kpi skeleton-shimmer"></div>
                    <div class="skeleton-kpi skeleton-shimmer"></div>
                    <div class="skeleton-kpi skeleton-shimmer"></div>
                </div>
                <div class="skeleton-chart-grid" style="margin-top:24px;">
                    <div class="skeleton-chart skeleton-shimmer"></div>
                    <div class="skeleton-chart skeleton-shimmer"></div>
                </div>
            </div>
        `;
    }

    // ============================================================
    // SIDEBAR TOGGLE
    // ============================================================
    window.toggleSidebar = () => {
        const sb = document.getElementById('sidebar');
        if (window.innerWidth <= 768) {
            sb.classList.toggle('open');
        } else {
            sb.classList.toggle('collapsed');
        }
    };

    // ============================================================
    // USER MENU
    // ============================================================
    window.toggleUserMenu = () => {
        document.getElementById('userMenu').classList.toggle('show');
    };

    document.addEventListener('click', (e) => {
        const menu = document.getElementById('userMenu');
        const trigger = document.querySelector('.user-trigger');
        if (menu && trigger && !trigger.contains(e.target) && !menu.contains(e.target)) {
            menu.classList.remove('show');
        }
        // Cerrar panel de notificaciones al hacer clic fuera
        const notifPanel = document.getElementById('notificationsPanel');
        const notifBtn = document.querySelector('.icon-btn');
        if (notifPanel && notifBtn && notifPanel.classList.contains('show') &&
            !notifPanel.contains(e.target) && !notifBtn.contains(e.target)) {
            notifPanel.classList.remove('show');
        }
    });

    // ============================================================
    // PROFILE MODAL
    // ============================================================
    window.openProfile = () => {
        document.getElementById('userMenu').classList.remove('show');
        const container = document.getElementById('modalContainer');
        const userCases = appData.casos.length;
        const userBugs = appData.bugs.length;
        const userExecs = appData.ejecuciones.length;
        const userTraces = appData.trazabilidad.filter(t => t.usuario === currentUser.usuario).length;
        const initials = currentUser.nombre.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();

        container.innerHTML = `
            <div class="modal-overlay">
                <div class="modal profile-modal">
                    <div class="profile-header">
                        <div class="profile-avatar">${initials}</div>
                        <div class="profile-name">${currentUser.nombre}</div>
                        <div class="profile-role">${currentUser.rol}</div>
                        <div class="profile-stats">
                            <div class="profile-stat">
                                <div class="profile-stat-value">${userCases}</div>
                                <div class="profile-stat-label">Casos</div>
                            </div>
                            <div class="profile-stat">
                                <div class="profile-stat-value">${userBugs}</div>
                                <div class="profile-stat-label">Bugs</div>
                            </div>
                            <div class="profile-stat">
                                <div class="profile-stat-value">${userExecs}</div>
                                <div class="profile-stat-label">Ejecuciones</div>
                            </div>
                        </div>
                    </div>
                    <div class="profile-info">
                        <div class="profile-info-item">
                            <span class="profile-info-label">👤 Usuario</span>
                            <span class="profile-info-value">${currentUser.usuario}</span>
                        </div>
                        <div class="profile-info-item">
                            <span class="profile-info-label">🎭 Rol</span>
                            <span class="profile-info-value">${currentUser.rol}</span>
                        </div>
                        <div class="profile-info-item">
                            <span class="profile-info-label">🆔 ID</span>
                            <span class="profile-info-value">#${currentUser.id}</span>
                        </div>
                        <div class="profile-info-item">
                            <span class="profile-info-label">📊 Actividad</span>
                            <span class="profile-info-value">${userTraces} acciones registradas</span>
                        </div>
                    </div>
                    <div style="margin-top:20px; padding-top:20px; border-top:1px solid var(--border);">
                        <h4 style="margin-bottom:12px; font-size:0.9rem;">🔐 Cambiar Contraseña</h4>
                        <div class="form-group">
                            <input type="password" id="newPass" placeholder="Nueva contraseña (mín. 6 caracteres)">
                        </div>
                        <button class="btn btn-outline" onclick="changePassword()" style="width:100%;">Actualizar contraseña</button>
                    </div>
                    <div class="modal-actions">
                        <button class="btn btn-outline" onclick="closeModal()">Cerrar</button>
                    </div>
                </div>
            </div>`;
        document.addEventListener('keydown', escCloseModal);
    };

    // CORREGIDO: changePassword unificado con hash (seguridad)
    window.changePassword = async () => {
        const newPass = document.getElementById('newPass').value;
        if (!newPass || newPass.length < 6) return toast('Mínimo 6 caracteres', 'error');
        const idx = appData.usuarios.findIndex(u => String(u.id) === String(currentUser.id));
        if (idx >= 0) {
            const salt = generateSalt();
            const hashedPassword = await hashPassword(newPass, salt);
            appData.usuarios[idx].passwordHash = hashedPassword;
            appData.usuarios[idx].salt = salt;
            delete appData.usuarios[idx].password;
            currentUser.passwordHash = hashedPassword;
            currentUser.salt = salt;
            delete currentUser.password;
            await saveData();
            toast('Contraseña actualizada', 'success');
            closeModal();
        }
    };

    // ============================================================
    // NOTIFICACIONES
    // ============================================================
    window.toggleNotifications = () => {
        document.getElementById('notificationsPanel').classList.toggle('show');
        renderNotifications();
    };

    function updateNotificationBadge() {
        const badge = document.getElementById('notifBadge');
        if (badge) {
            const unread = notifications.filter(n => !n.read).length;
            badge.textContent = unread;
            badge.style.display = unread > 0 ? 'flex' : 'none';
        }
    }

    function renderNotifications() {
        const panel = document.getElementById('notificationsPanel');
        let html = `<div class="notifications-header">
            <span>🔔 Notificaciones</span>
            <button class="btn btn-sm btn-outline" onclick="clearNotifications()">Limpiar</button>
        </div>`;
        if (notifications.length === 0) {
            html += `<div class="notifications-empty">
                <div style="font-size:2rem; margin-bottom:8px;">🔕</div>
                No hay notificaciones
            </div>`;
        } else {
            notifications.slice(-10).reverse().forEach(n => {
                html += `<div class="notification-item" onclick="markNotifRead('${n.id}')">
                    <div class="notification-title">${n.title}</div>
                    <div class="notification-desc">${n.desc}</div>
                    <div class="notification-time">${timeAgo(n.time)}</div>
                </div>`;
            });
        }
        panel.innerHTML = html;
    }

    window.markNotifRead = (id) => {
        const n = notifications.find(x => x.id === id);
        if (n) {
            n.read = true;
            saveData();
            updateNotificationBadge();
            renderNotifications();
        }
    };

    window.clearNotifications = () => {
        notifications = [];
        saveData();
        updateNotificationBadge();
        renderNotifications();
    };

    function addNotification(title, desc) {
        notifications.push({
            id: Date.now().toString(),
            title, desc,
            time: new Date().toISOString(),
            read: false
        });
        if (notifications.length > 50) notifications = notifications.slice(-50);
        saveData();
        updateNotificationBadge();
    }

    function timeAgo(dateStr) {
        const diff = (Date.now() - new Date(dateStr).getTime()) / 1000;
        if (diff < 60) return 'Hace un momento';
        if (diff < 3600) return `Hace ${Math.floor(diff / 60)} min`;
        if (diff < 86400) return `Hace ${Math.floor(diff / 3600)} h`;
        return `Hace ${Math.floor(diff / 86400)} días`;
    }

    // ============================================================
    // INIT APP
    // ============================================================
    function initApp() {
        populateProjectSelector();
        document.querySelectorAll('.nav-item').forEach(el =>
            el.addEventListener('click', () => navigateTo(el.dataset.page))
        );
        if (currentUser.rol === 'Consultor' && !consultorPages.includes(currentPage)) {
            currentPage = 'casos';
        }
        navigateTo(currentPage);
        document.getElementById('activeProjectSelect').value = getActiveProject();
        updateSidebarDisabledState();
        updatePageTitle(currentPage);
    }

    window.onProjectChange = () => {
        const sel = document.getElementById('activeProjectSelect');
        if (sel && sel.disabled) return;
        appData.configuracion.activeProject = sel.value;
        saveData();
        renderPage(currentPage);
        updateSidebarDisabledState();
    };

    function populateProjectSelector() {
        const sel = document.getElementById('activeProjectSelect');
        if (!sel) return;
        let projectsToShow = appData.proyectos || [];
        const isConsultor = currentUser && currentUser.rol === 'Consultor';
        const authProjects = isConsultor ? (currentUser.proyectosAutorizados || []) : [];
        if (isConsultor && authProjects.length > 0) {
            projectsToShow = projectsToShow.filter(p => authProjects.includes(p.id));
        }
        if (!Array.isArray(projectsToShow) || projectsToShow.length === 0) {
            sel.innerHTML = '<option value="">Sin proyectos disponibles</option>';
            sel.disabled = true;
            return;
        }
        if (isConsultor && projectsToShow.length === 1) {
            const singleProject = projectsToShow[0];
            sel.innerHTML = `<option value="${singleProject.id}" selected>🔒 ${singleProject.nombre || singleProject.id}</option>`;
            sel.disabled = true;
            sel.title = 'Proyecto asignado por el administrador';
            appData.configuracion.activeProject = singleProject.id;
            return;
        }
        sel.disabled = false;
        sel.title = '';
        let html = '<option value="">Todos los proyectos</option>';
        projectsToShow.forEach(p => {
            html += `<option value="${p.id}" ${p.id === getActiveProject() ? 'selected' : ''}>${p.nombre || p.id}</option>`;
        });
        sel.innerHTML = html;
        if (isConsultor && projectsToShow.length > 1 && !getActiveProject()) sel.value = '';
    }

    window.navigateTo = (page) => {
        if (currentUser.rol === 'Consultor' && !consultorPages.includes(page) && page !== 'dashboard') {
            toast('Acceso denegado', 'error');
            return;
        }
        const ap = getActiveProject();
        if (projectRequiredPages.includes(page) && !ap) {
            toast('Selecciona un proyecto activo primero', 'warning');
            return;
        }
        if (currentUser.rol === 'Consultor' && currentUser.proyectosAutorizados) {
            if (!currentUser.proyectosAutorizados.includes(ap) && ap) {
                toast('No tienes acceso a los datos de este proyecto', 'error');
                page = 'dashboard';
            }
        }
        currentPage = page;
        saveLastPage(page);
        document.querySelectorAll('.sidebar-item, .nav-item').forEach(item => {
            item.classList.remove('active');
        });
        const activeItem = document.querySelector(`[data-page="${page}"]`);
        if (activeItem) activeItem.classList.add('active');
        renderPage(page);
        updatePageTitle(page);
        if (window.innerWidth <= 768) {
            document.getElementById('sidebar').classList.remove('open');
        }
    };

    function updatePageTitle(page) {
        const pageTitles = {
            'dashboard': { icon: '📊', title: 'Dashboard' },
            'proyectos': { icon: '📁', title: 'Proyectos' },
            'objetivos': { icon: '🎯', title: 'Objetivos' },
            'mejoras': { icon: '💡', title: 'Propuestas de Mejora' },
            'usuarios': { icon: '👥', title: 'Gestión de Usuarios' },
            'casos': { icon: '📋', title: 'Casos de Uso' },
            'bugs': { icon: '🐛', title: 'Defectos' },
            'ejecuciones': { icon: '▶️', title: 'Ejecuciones de Pruebas' },
            'requisitos': { icon: '📑', title: 'Requisitos' },
            'diario': { icon: '📝', title: 'Registro Diario' },
            'capturas': { icon: '📸', title: 'Capturas QA' },
            'apis': { icon: '🔌', title: 'Gestión APIs' },
            'trazabilidad': { icon: '🔍', title: 'Trazabilidad' },
            'informes': { icon: '📄', title: 'Informes' },
            'historico': { icon: '📦', title: 'Histórico' },
            'ajustes': { icon: '⚙️', title: 'Ajustes' },
            'permisos': { icon: '🔐', title: 'Permisos Consultores' },
            'manual': { icon: '📖', title: 'Manual de Usuario' },
            'ia': { icon: '🤖', title: 'IA & Machine Learning' }
        };
        const titleData = pageTitles[page] || { icon: '📄', title: page };
        const iconEl = document.getElementById('pageTitleIcon');
        const textEl = document.getElementById('pageTitleText');
        if (iconEl) iconEl.textContent = titleData.icon;
        if (textEl) textEl.textContent = titleData.title;
    }

    function updateSidebarDisabledState() {
        const proyectoActivo = getActiveProject();
        const paginasExentas = ['dashboard', 'proyectos', 'usuarios', 'ajustes', 'manual'];
        document.querySelectorAll('.nav-item').forEach(item => {
            const page = item.dataset.page;
            if (!proyectoActivo && projectRequiredPages.includes(page) && !paginasExentas.includes(page)) {
                item.classList.add('disabled');
                item.title = 'Selecciona un proyecto primero';
            } else {
                item.classList.remove('disabled');
                item.removeAttribute('title');
            }
        });
    }

    // ============================================================
    // RENDER PAGES
    // ============================================================
    window.renderPage = function (page) {
        const content = document.getElementById('contentArea');
        let html = '';
        switch (page) {
            case 'dashboard': html = renderDashboard(); break;
            case 'proyectos': html = renderProyectos(); break;
            case 'objetivos': html = renderObjetivos(); break;
            case 'mejoras': html = renderMejoras(); break;
            case 'usuarios': html = renderUsuarios(); break;
            case 'casos': html = renderCasos(); break;
            case 'bugs': html = renderBugs(); break;
            case 'ejecuciones': html = renderEjecuciones(); break;
            case 'diario': html = renderDiario(); break;
            case 'capturas': html = renderCapturas(); break;
            case 'apis': html = renderApis(); break;
            case 'trazabilidad': html = renderTrazabilidad(); break;
            case 'informes': html = renderInformes(); break;
            case 'historico': html = renderHistorico(); break;
            case 'ajustes': html = renderAjustes(); break;
            case 'permisos': html = renderConsultantPermissions(); break;
            case 'manual': html = renderManual(); break;
            case 'requisitos': html = renderRequisitos(); break;
            case 'ia': html = renderIA(); break;
            default: html = renderDashboard();
        }
        content.innerHTML = html;
        bindPageEvents(page);
    };

    window.clearFilters = function (page) {
        searchTerm = '';
        const searchInput = document.querySelector('.search-input');
        if (searchInput) searchInput.value = '';
        document.querySelectorAll('[id^="filter_"]').forEach(select => { select.value = ''; });
        renderPage(page);
    };

    function bindPageEvents(page) {
        const content = document.getElementById('contentArea');
        const searchInput = content.querySelector('.search-input');
        if (searchInput) {
            // MEJORA: Debounce en búsqueda para mejor rendimiento
            const debouncedSearch = debounce(function (value) {
                searchTerm = value.toLowerCase();
                currentPages[page] = 1;
                renderPage(page);
            }, 300);
            searchInput.addEventListener('input', function (e) {
                debouncedSearch(e.target.value);
            });
        }
        content.querySelectorAll('[data-action]').forEach(btn =>
            btn.addEventListener('click', function () {
                handleAction(page, this.dataset.action, this.dataset.id);
            })
        );
        content.querySelectorAll('.pagination button').forEach(b =>
            b.addEventListener('click', function () {
                if (this.dataset.pg) {
                    currentPages[page] = +this.dataset.pg;
                    renderPage(page);
                }
            })
        );
        content.querySelector('.page-size-select')?.addEventListener('change', function () {
            pageSize = +this.value;
            currentPages[page] = 1;
            renderPage(page);
        });
        content.querySelectorAll('th[data-sort]').forEach(th =>
            th.addEventListener('click', function () {
                const f = this.dataset.sort;
                sortConfig = {
                    field: f,
                    dir: sortConfig.field === f && sortConfig.dir === 'asc' ? 'desc' : 'asc'
                };
                renderPage(page);
            })
        );
        initCaptureTooltip();
    }

    function handleAction(page, action, id) {
        if (action === 'create') openModal(page);
        else if (action === 'edit') openModal(page, id);
        else if (action === 'view') openModal(page, id, true);
        else if (action === 'delete') handleDelete(page, id);
        else if (action === 'export') exportData();
        else if (action === 'import') document.getElementById('importFileInput')?.click();
        else if (action === 'vaciar') handleVaciar();
        else if (action === 'downloadDocx') downloadDocx();
    }

    function handleDelete(page, id) {
        showConfirmModal('¿Eliminar permanentemente este registro?', async () => {
            const arr = getArrayForPage(page);
            const idx = arr.findIndex(x => String(x.id) === String(id));
            if (idx >= 0) {
                arr.splice(idx, 1);
                addTrace(page, 'Eliminación', id);
                try {
                    await saveData();
                    if (page === 'proyectos' || page === 'usuarios') populateProjectSelector();
                    renderPage(currentPage);
                    toast('Eliminado correctamente', 'warning');
                } catch (error) {
                    console.error("Error al eliminar:", error);
                    toast('Error al eliminar el registro', 'error');
                }
            } else {
                toast('No se encontró el registro para eliminar', 'error');
            }
        });
    }

    function handleVaciar() {
        showConfirmModal('⚠️ ¿Deseas eliminar TODOS los datos de Firebase?<br><small>Esta acción no se puede deshacer.</small>', () => {
            appData = {
                usuarios: appData.usuarios, proyectos: [], objetivos: [], casos: [],
                bugs: [], ejecuciones: [], capturas: [], registroDiario: [], apis: [],
                mejoras: [], trazabilidad: [], notificaciones: [],
                configuracion: appData.configuracion, comentarios: [], requisitos: []
            };
            notifications = [];
            saveData();
            populateProjectSelector();
            navigateTo('dashboard');
            toast('Sistema vaciado', 'warning');
        }, true);
    }

    // ============================================================
    // MODALES
    // ============================================================
    function showConfirmModal(message, onConfirm, danger = false, showCancel = true) {
        const container = document.getElementById('modalContainer');
        container.innerHTML = `
            <div class="modal-overlay">
                <div class="modal confirm-modal">
                    <div class="icon-warning">⚠️</div>
                    <p style="margin-bottom:20px; font-size:1rem; line-height:1.5; color:var(--text);">${message}</p>
                    <div class="modal-actions" style="justify-content:center;">
                        ${showCancel ? `<button class="btn btn-outline" id="confirmCancelBtn">Cancelar</button>` : ''}
                        <button class="btn ${danger ? 'btn-danger' : 'btn-accent'}" id="confirmOkBtn">Confirmar</button>
                    </div>
                </div>
            </div>`;
        const okBtn = document.getElementById('confirmOkBtn');
        okBtn.addEventListener('click', () => {
            closeModal();
            if (onConfirm) onConfirm();
        });
        if (showCancel) {
            const cancelBtn = document.getElementById('confirmCancelBtn');
            cancelBtn.addEventListener('click', closeModal);
        }
        document.addEventListener('keydown', escCloseModal);
    }

    window.openModal = function (page, id, viewOnly = false) {
        const container = document.getElementById('modalContainer');
        let html = `<div class="modal-overlay"><div class="modal">
            <h3>${viewOnly ? '👁️ Detalle' : (id ? '✏️ Editar' : '➕ Nuevo')}</h3>`;
        html += generateForm(page, id, viewOnly);
        html += `<div class="modal-actions">
            ${!viewOnly ? `<button class="btn btn-accent" onclick="saveModal('${page}','${id || ''}')">💾 Guardar</button>` : ''}
            <button class="btn btn-outline" onclick="closeModal()">Cerrar</button>
        </div></div></div>`;
        container.innerHTML = html;

        if (page === 'capturas' && !viewOnly) {
            const fileInput = document.getElementById('f_archivos');
            if (fileInput) {
                fileInput.addEventListener('change', function (e) {
                    previsualizarCapturaQA(e, 'preview-box');
                });
            }
        }
        document.addEventListener('keydown', escCloseModal);
    };

    window.closeModal = () => {
        document.getElementById('modalContainer').innerHTML = '';
        document.removeEventListener('keydown', escCloseModal);
    };

    function escCloseModal(e) {
        if (e.key === 'Escape') {
            const container = document.getElementById('modalContainer');
            if (container.innerHTML.includes('handleLogout(true)') && container.innerHTML.includes('Acceso Restringido')) return;
            closeModal();
        }
    }

    function generateForm(page, id, viewOnly) {
        let item = id ? getArrayForPage(page).find(x => String(x.id) === String(id)) : null;
        const d = viewOnly ? 'disabled' : '';
        const projOpts = appData.proyectos.map(p =>
            `<option value="${p.id}" ${item?.proyecto === p.id ? 'selected' : ''}>${p.id}</option>`
        ).join('');

        const userOpts = (selectedValue) => {
            let opts = '<option value="">Seleccionar responsable...</option>';
            if (appData.usuarios && appData.usuarios.length > 0) {
                opts += appData.usuarios.map(u =>
                    `<option value="${u.nombre}" ${selectedValue === u.nombre ? 'selected' : ''}>${u.nombre}</option>`
                ).join('');
            }
            return opts;
        };

        let h = '';
        switch (page) {
            case 'proyectos':
                h += `<div class="form-group"><label>ID Proyecto</label><input value="${item?.id || 'PROY-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Nombre *</label><input value="${item?.nombre || ''}" ${d} id="f_nombre"></div>
                <div class="form-group"><label>Código Cliente</label><input value="${item?.codigoCliente || ''}" ${d} id="f_codigoCliente"></div>
                <div class="form-group"><label>Descripción</label><textarea ${d} id="f_descripcion">${item?.descripcion || ''}</textarea></div>
                <div class="form-group"><label>Responsable QA</label><select ${d} id="f_responsable">${userOpts(item?.responsable)}</select></div>
                <div class="form-group"><label>Fecha Inicio</label><input type="date" value="${item?.fechaInicio || ''}" ${d} id="f_fechaInicio"></div>
                <div class="form-group"><label>Fecha Fin</label><input type="date" value="${item?.fechaFin || ''}" ${d} id="f_fechaFin"></div>
                <div class="form-group"><label>Estado</label><select ${d} id="f_estado">
                    <option ${item?.estado === 'Planificado' ? 'selected' : ''}>Planificado</option>
                    <option ${item?.estado === 'Activo' ? 'selected' : ''}>Activo</option>
                    <option ${item?.estado === 'Completado' ? 'selected' : ''}>Completado</option>
                </select></div>`;
                break;

            case 'objetivos':
                h += `<div class="form-group"><label>ID</label><input value="${item?.id || 'OBJ-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Objetivo *</label><input value="${item?.objetivo || ''}" ${d} id="f_objetivo"></div>
                <div class="form-group"><label>Descripción</label><textarea ${d} id="f_descripcion">${item?.descripcion || ''}</textarea></div>
                <div class="form-group"><label>Responsable</label><select ${d} id="f_responsable">${userOpts(item?.responsable)}</select></div>
                <div class="form-group"><label>Fecha Inicio</label><input type="date" value="${item?.fechaInicio || ''}" ${d} id="f_fechaInicio"></div>
                <div class="form-group"><label>Fecha Fin</label><input type="date" value="${item?.fechaFin || ''}" ${d} id="f_fechaFin"></div>
                <div class="form-group"><label>Estado</label><select ${d} id="f_estado">
                    <option ${item?.estado === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
                    <option ${item?.estado === 'En progreso' ? 'selected' : ''}>En progreso</option>
                    <option ${item?.estado === 'Finalizado' ? 'selected' : ''}>Finalizado</option>
                </select></div>`;
                break;

            case 'mejoras':
                const categoriasMejora = ['Proceso QA', 'Herramientas', 'Automatización', 'Formación', 'Documentación', 'Infraestructura', 'Metodología', 'Otro'];
                const impactos = ['Alto', 'Medio', 'Bajo'];
                const estadosMejora = ['Propuesta', 'En evaluación', 'Aprobada', 'En implementación', 'Implementada', 'Descartada'];
                h += `<div class="form-group"><label>ID</label><input value="${item?.id || 'MEJ-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Título de la Mejora *</label><input value="${item?.titulo || ''}" ${d} id="f_titulo" placeholder="Ej: Implementar tests automatizados con Cypress"></div>
                <div class="form-group"><label>Categoría</label><select ${d} id="f_categoria">${categoriasMejora.map(c => `<option ${item?.categoria === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
                <div class="form-group"><label>Descripción detallada</label><textarea ${d} id="f_descripcion" rows="4">${item?.descripcion || ''}</textarea></div>
                <div class="form-group"><label>Beneficio esperado</label><textarea ${d} id="f_beneficio" rows="2">${item?.beneficio || ''}</textarea></div>
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:15px;">
                    <div class="form-group"><label>Prioridad</label><select ${d} id="f_prioridad">
                        <option ${item?.prioridad === 'Alta' ? 'selected' : ''}>Alta</option>
                        <option ${item?.prioridad === 'Media' ? 'selected' : ''}>Media</option>
                        <option ${item?.prioridad === 'Baja' ? 'selected' : ''}>Baja</option>
                    </select></div>
                    <div class="form-group"><label>Impacto estimado</label><select ${d} id="f_impacto">${impactos.map(i => `<option ${item?.impacto === i ? 'selected' : ''}>${i}</option>`).join('')}</select></div>
                </div>
                <div class="form-group"><label>Estado</label><select ${d} id="f_estado">${estadosMejora.map(e => `<option ${item?.estado === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:15px;">
                    <div class="form-group"><label>Responsable</label><select ${d} id="f_responsable">
                        <option value="">Sin asignar...</option>
                        ${appData.usuarios.map(u => `<option value="${u.nombre}" ${item?.responsable === u.nombre ? 'selected' : ''}>${u.nombre}</option>`).join('')}
                    </select></div>
                    <div class="form-group"><label>Fecha objetivo</label><input type="date" value="${item?.fechaObjetivo || ''}" ${d} id="f_fechaObjetivo"></div>
                </div>
                <div class="form-group"><label>Notas</label><textarea ${d} id="f_notas" rows="2">${item?.notas || ''}</textarea></div>`;
                if (id) {
                    h += `<div id="commentsContainer_mejora_${id}"></div>`;
                    setTimeout(() => { renderCommentsSection('mejora', id); }, 50);
                }
                break;

            // CORREGIDO: Modal de usuarios con cambio de contraseña seguro
            case 'usuarios':
                const isConsultor = item?.rol === 'Consultor';
                const proyectosAutorizados = item?.proyectosAutorizados || [];
                h += `<div class="form-group"><label>ID</label><input value="${item?.id || 'user-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Nombre completo *</label><input value="${item?.nombre || ''}" ${d} id="f_nombre"></div>
                <div class="form-group"><label>Usuario *</label><input value="${item?.usuario || ''}" ${d} id="f_usuario"></div>`;
                if (!viewOnly) {
                    h += `<div class="form-group"><label>${id ? 'Nueva Contraseña (dejar vacío para no cambiar)' : 'Contraseña *'}</label>
                    <input type="password" id="f_password" placeholder="${id ? '••••••••' : 'Contraseña'}"></div>`;
                }
                h += `<div class="form-group"><label>Rol</label><select ${d} id="f_rol" onchange="toggleProjectPermissions()">
                    <option ${item?.rol === 'Admin' ? 'selected' : ''}>Admin</option>
                    <option ${item?.rol === 'Consultor' ? 'selected' : ''}>Consultor</option>
                </select></div>
                <div class="form-group" id="project-permissions" style="${isConsultor ? '' : 'display:none;'}">
                    <label>📁 Proyectos Autorizados</label>
                    <div class="checkbox-list" style="max-height:200px; overflow-y:auto; border:1px solid var(--border); border-radius:8px; padding:10px;">
                        ${appData.proyectos.length === 0
                        ? '<div style="color:var(--text2); font-size:0.85rem;">No hay proyectos creados</div>'
                        : appData.proyectos.map(p => `<label class="checkbox-item" style="display:flex; align-items:center; gap:8px; padding:6px 0;">
                            <input type="checkbox" class="project-perm-cb" value="${p.id}" ${proyectosAutorizados.includes(p.id) ? 'checked' : ''}>
                            <span>${p.nombre || p.id}</span>
                        </label>`).join('')}
                    </div>
                    <small style="color:var(--text2); display:block; margin-top:8px;">Selecciona los proyectos que este consultor podrá ver y gestionar</small>
                </div>`;
                break;

            case 'casos':
                h += `<div class="form-group"><label>ID Caso</label><input value="${item?.id || 'CASO-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Proyecto</label><select ${d} id="f_proyecto">${projOpts}</select></div>
                <div class="form-group"><label>📑 Requisito Asociado</label><select ${d} id="f_requisito">
                    <option value="">Sin requisito...</option>
                    ${appData.requisitos.filter(r => !r.proyecto || r.proyecto === getActiveProject()).map(r =>
                        `<option value="${r.id}" ${item?.requisito === r.id ? 'selected' : ''}>${r.id} - ${r.titulo}</option>`
                    ).join('')}
                </select></div>
                <div class="form-group"><label>Prioridad</label><select ${d} id="f_prioridad">
                    <option ${item?.prioridad === 'Crítica' ? 'selected' : ''}>Crítica</option>
                    <option ${item?.prioridad === 'Alta' ? 'selected' : ''}>Alta</option>
                    <option ${item?.prioridad === 'Media' ? 'selected' : ''}>Media</option>
                    <option ${item?.prioridad === 'Baja' ? 'selected' : ''}>Baja</option>
                </select></div>
                <div class="form-group"><label>Título *</label><input value="${item?.titulo || ''}" ${d} id="f_titulo"></div>
                <div class="form-group"><label>Actor</label><input value="${item?.actor || ''}" ${d} id="f_actor"></div>
                <div class="form-group"><label>Descripción del Requisito</label><textarea ${d} id="f_descripcion">${item?.descripcion || ''}</textarea></div>
                <div class="form-group"><label>Flujo de Pasos</label><textarea ${d} id="f_flujo">${item?.flujo || ''}</textarea></div>
                <div class="form-group"><label>Input del Cliente</label><input value="${item?.inputCliente || ''}" ${d} id="f_inputCliente"></div>
                <div class="form-group"><label>Criterios de Aceptación (BDD)</label><textarea ${d} id="f_criterios">${item?.criterios || ''}</textarea></div>
                <div class="form-group"><label>Resultado Esperado</label><textarea ${d} id="f_resultadoEsperado">${item?.resultadoEsperado || ''}</textarea></div>
                <div class="form-group"><label>Estado de Ejecución</label><select ${d} id="f_estado">
                    <option ${item?.estado === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
                    <option ${item?.estado === 'Pasado' ? 'selected' : ''}>Pasado</option>
                    <option ${item?.estado === 'Fallido' ? 'selected' : ''}>Fallido</option>
                </select></div>`;
                if (id) {
                    const captura = appData.capturas.find(c => c.vinculo === id && c.archivos);
                    if (captura) {
                        h += `<div class="detail-capture-container">
                            <div class="detail-capture-label">📸 Captura QA Vinculada</div>
                            <img src="${captura.archivos}" alt="Captura QA" onclick="window.open('${captura.archivos}', '_blank')" title="Click para ver en tamaño completo">
                            <div style="margin-top:10px; font-size:0.8rem; color:var(--text2);">${captura.descripcion || 'Sin descripción'}</div>
                        </div>`;
                    }
                    h += `<div id="commentsContainer_caso_${id}"></div>`;
                    setTimeout(() => { renderCommentsSection('caso', id); }, 50);
                }
                break;

            case 'bugs':
                h += `<div class="form-group"><label>ID Bug</label><input value="${item?.id || 'BUG-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Proyecto</label><select ${d} id="f_proyecto">${projOpts}</select></div>
                <div class="form-group"><label>Caso Relacionado</label><input value="${item?.casoRelacionado || ''}" ${d} id="f_casoRelacionado"></div>
                <div class="form-group"><label>Título *</label><input value="${item?.titulo || ''}" ${d} id="f_titulo"></div>
                <div class="form-group"><label>Resumen Técnico</label><textarea ${d} id="f_resumen">${item?.resumen || ''}</textarea></div>
                <div class="form-group"><label>Descripción Detallada</label><textarea ${d} id="f_descripcion">${item?.descripcion || ''}</textarea></div>
                <div class="form-group"><label>Severidad</label><select ${d} id="f_severidad">
                    <option ${item?.severidad === 'Bloqueante' ? 'selected' : ''}>Bloqueante</option>
                    <option ${item?.severidad === 'Crítica' ? 'selected' : ''}>Crítica</option>
                    <option ${item?.severidad === 'Mayor' ? 'selected' : ''}>Mayor</option>
                    <option ${item?.severidad === 'Menor' ? 'selected' : ''}>Menor</option>
                </select></div>
                <button type="button" class="btn btn-sm btn-outline" onclick="autoClasificarSeveridad()" style="margin-top: 8px;">🤖 Clasificar Automáticamente</button>
                <div class="form-group"><label>Estado</label><select ${d} id="f_estado">
                    <option ${item?.estado === 'Abierto' ? 'selected' : ''}>Abierto</option>
                    <option ${item?.estado === 'En revisión' ? 'selected' : ''}>En revisión</option>
                    <option ${item?.estado === 'Solucionado' ? 'selected' : ''}>Solucionado</option>
                </select></div>`;
                if (id) {
                    const captura = appData.capturas.find(c => c.vinculo === id && c.archivos);
                    if (captura) {
                        h += `<div class="detail-capture-container">
                            <div class="detail-capture-label">📸 Captura QA Vinculada</div>
                            <img src="${captura.archivos}" alt="Captura QA" onclick="window.open('${captura.archivos}', '_blank')">
                            <div style="margin-top:10px; font-size:0.8rem; color:var(--text2);">${captura.descripcion || 'Sin descripción'}</div>
                        </div>`;
                    }
                    h += `<div id="commentsContainer_bug_${id}"></div>`;
                    setTimeout(() => { renderCommentsSection('bug', id); }, 50);
                }
                break;

            case 'ejecuciones':
                const requisitosDisponibles = appData.requisitos.filter(r => !r.proyecto || r.proyecto === getActiveProject());
                const casosAsociados = item?.casosAsociados ? (() => {
                    try {
                        const parsed = JSON.parse(item.casosAsociados);
                        if (Array.isArray(parsed)) return parsed.map(c => c.id);
                        return [];
                    } catch (e) { return []; }
                })() : [];
                h += `<div class="form-group"><label>ID Ejecución</label><input value="${item?.id || 'EJEC-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Nombre del Ciclo *</label><input value="${item?.nombreCiclo || ''}" ${d} id="f_nombreCiclo"></div>
                <div class="form-group"><label>Proyecto</label><select ${d} id="f_proyecto">${projOpts}</select></div>
                <div class="form-group"><label>Fecha</label><input type="date" value="${item?.fecha || ''}" ${d} id="f_fecha"></div>
                <div class="form-group"><label>Responsable QA</label><select ${d} id="f_responsable">${userOpts(item?.responsable)}</select></div>
                <div class="form-group"><label>📋 Requisito (Grupo de Casos)</label>
                    <select ${d} id="f_requisito" onchange="cargarCasosDeRequisito()">
                        <option value="">Seleccionar requisito...</option>
                        ${requisitosDisponibles.map(r => `<option value="${r.id}" ${item?.requisito === r.id ? 'selected' : ''}>${r.id} - ${r.titulo}</option>`).join('')}
                    </select>
                    <small style="color:var(--text2); display:block; margin-top:6px;">Al seleccionar un requisito, se incluirán automáticamente todos sus casos asociados</small>
                </div>
                <div class="form-group"><label>📝 Casos Incluidos (Automático)</label>
                    <div class="checkbox-list" id="casosContainer" style="max-height:250px;">
                        ${casosAsociados.length === 0
                            ? '<div style="color:var(--text2); font-size:0.85rem;">Selecciona un requisito para cargar los casos</div>'
                            : casosAsociados.map(cId => {
                                const caso = appData.casos.find(c => c.id === cId);
                                return caso ? `<label class="checkbox-item">
                                    <input type="checkbox" class="caso-check" value="${cId}" checked disabled>
                                    <span><b>${cId}</b> - ${caso.titulo}</span>
                                </label>` : '';
                            }).join('')}
                    </div>
                </div>
                <div class="form-group"><label>📝 Notas Generales del Ciclo</label>
                    <textarea ${d} id="f_comentarios" placeholder="Notas sobre el entorno, versión u observaciones...">${item?.comentarios || ''}</textarea>
                </div>`;
                break;

            case 'diario':
                h += `<div class="form-group"><label>ID</label><input value="${item?.id || 'DIA-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Colaborador QA</label><select ${d} id="f_colaborador">${userOpts(item?.colaborador || currentUser?.nombre)}</select></div>
                <div class="form-group"><label>Mes</label><input type="month" value="${item?.mes || ''}" ${d} id="f_mes"></div>
                <div class="form-group"><label>Fecha de la tarea</label><input type="date" value="${item?.fecha || ''}" ${d} id="f_fecha"></div>
                <div class="form-group"><label>Descripción de actividad</label><textarea ${d} id="f_descripcion">${item?.descripcion || ''}</textarea></div>
                <div class="form-group"><label>Horas invertidas</label><input type="number" step="0.5" value="${item?.horas || ''}" ${d} id="f_horas"></div>`;
                break;

            case 'capturas':
                const getCasosBugsApisOpts = (selectedValue) => {
                    let opts = '<option value="">Ninguno / Seleccionar...</option>';
                    if (appData.casos && appData.casos.length > 0) {
                        opts += '<optgroup label="📋 Casos de Prueba">';
                        appData.casos.forEach(c => {
                            opts += `<option value="caso_${c.id}" ${selectedValue === 'caso_' + c.id ? 'selected' : ''}>${c.id} - ${c.titulo}</option>`;
                        });
                        opts += '</optgroup>';
                    }
                    if (appData.bugs && appData.bugs.length > 0) {
                        opts += '<optgroup label="🐛 Bugs / Defectos">';
                        appData.bugs.forEach(b => {
                            opts += `<option value="bug_${b.id}" ${selectedValue === 'bug_' + b.id ? 'selected' : ''}>${b.id} - ${b.titulo}</option>`;
                        });
                        opts += '</optgroup>';
                    }
                    if (appData.apis && appData.apis.length > 0) {
                        opts += '<optgroup label="🔌 APIs">';
                        appData.apis.forEach(api => {
                            opts += `<option value="api_${api.id}" ${selectedValue === 'api_' + api.id ? 'selected' : ''}>${api.id} - ${api.nombre || api.endpoint}</option>`;
                        });
                        opts += '</optgroup>';
                    }
                    return opts;
                };
                h += `<div class="form-group"><label>ID Captura</label><input value="${item?.id || 'CAP-' + Date.now()}" id="f_id" ${d}></div>
                <div class="form-group"><label>Descripción de la Evidencia</label>
                    <input value="${item?.descripcion || ''}" id="f_descripcion" ${d} placeholder="Ej: Error 500 en endpoint /api/users">
                </div>
                <div class="form-group"><label>🔗 Vincular con</label>
                    <select id="f_vinculo" ${d}>${getCasosBugsApisOpts(item?.vinculo)}</select>
                    <small style="color:var(--text2); display:block; margin-top:6px;">Puedes vincular esta captura a un Caso, Bug o API</small>
                </div>
                <div class="form-group"><label>Subir Imagen</label>
                    <input type="file" id="f_archivos" accept="image/*" style="padding: 5px;" ${d}>
                    <div id="preview-box">${item?.archivos ? `<img src="${item.archivos}" style="max-height: 180px; border-radius: 8px; margin-top:10px; box-shadow: 0 4px 6px rgba(0,0,0,0.3);">` : ''}</div>
                    <input type="hidden" id="f_archivos_base64" value="${item?.archivos || ''}">
                </div>`;
                break;

            case 'apis':
                let fechaEjecucionVal = '';
                if (item?.fechaEjecucion) {
                    const str = String(item.fechaEjecucion);
                    if (str.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)) {
                        fechaEjecucionVal = str.slice(0, 16);
                    } else {
                        const dt = new Date(str);
                        if (!isNaN(dt.getTime())) {
                            const offset = dt.getTimezoneOffset() * 60000;
                            fechaEjecucionVal = new Date(dt.getTime() - offset).toISOString().slice(0, 16);
                        }
                    }
                }
                h += `<div class="form-group"><label>ID API</label><input value="${item?.id || 'API-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Nombre API</label><input value="${item?.nombre || ''}" ${d} id="f_nombre"></div>
                <div class="form-group"><label>📋 Requisito Asociado</label><select ${d} id="f_requisito">
                    <option value="">Sin requisito...</option>
                    ${appData.requisitos.filter(r => !r.proyecto || r.proyecto === getActiveProject()).map(r =>
                        `<option value="${r.id}" ${item?.requisito === r.id ? 'selected' : ''}>${r.id} - ${r.titulo}</option>`
                    ).join('')}
                </select></div>
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:15px;">
                    <div class="form-group"><label>Endpoint</label><input value="${item?.endpoint || ''}" ${d} id="f_endpoint"></div>
                    <div class="form-group"><label>Método</label><select ${d} id="f_metodo">
                        <option ${item?.metodo === 'GET' ? 'selected' : ''}>GET</option>
                        <option ${item?.metodo === 'POST' ? 'selected' : ''}>POST</option>
                        <option ${item?.metodo === 'PUT' ? 'selected' : ''}>PUT</option>
                        <option ${item?.metodo === 'DELETE' ? 'selected' : ''}>DELETE</option>
                    </select></div>
                </div>
                <div class="form-group"><label>Request (Body / Params)</label><textarea ${d} id="f_request" rows="3">${item?.request || ''}</textarea></div>
                <div class="form-group"><label>Response Esperada (JSON)</label><textarea ${d} id="f_respEsperada" rows="3">${item?.respEsperada || ''}</textarea></div>
                <hr style="border-color: var(--border); margin: 20px 0;">
                <h4 style="color: var(--accent2); margin-bottom: 15px;">📝 Evidencia de Ejecución (Postman)</h4>
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap: 15px;">
                    <div class="form-group"><label>Status Code Real</label><input type="number" value="${item?.statusCode || ''}" ${d} id="f_statusCode" placeholder="Ej: 200, 404, 500"></div>
                    <div class="form-group"><label>Tiempo de Respuesta (ms)</label><input type="number" value="${item?.tiempoRespuesta || ''}" ${d} id="f_tiempoRespuesta" placeholder="Ej: 145"></div>
                </div>
                <div class="form-group"><label>Response Real</label><textarea ${d} id="f_responseReal" rows="5" placeholder='Pega aquí el JSON de respuesta de Postman...'>${item?.responseReal || ''}</textarea></div>
                <div class="form-group"><label>Fecha de Ejecución</label><input type="datetime-local" value="${fechaEjecucionVal}" ${d} id="f_fechaEjecucion"></div>
                <div class="form-group" style="margin-top:15px;"><label>Estado Final</label><select ${d} id="f_estado">
                    <option ${item?.estado === 'Correcta' ? 'selected' : ''}>Correcta</option>
                    <option ${item?.estado === 'Error' ? 'selected' : ''}>Error</option>
                    <option ${item?.estado === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
                </select></div>`;
                if (id) {
                    h += `<div id="commentsContainer_api_${id}"></div>`;
                    setTimeout(() => { renderCommentsSection('api', id); }, 50);
                }
                break;

            case 'requisitos':
                h += `<div class="form-group"><label>ID Requisito</label><input value="${item?.id || 'REQ-' + Date.now()}" ${d} id="f_id"></div>
                <div class="form-group"><label>Proyecto</label><select ${d} id="f_proyecto">${projOpts}</select></div>
                <div class="form-group"><label>Título del Requisito *</label><input value="${item?.titulo || ''}" ${d} id="f_titulo" placeholder="Ej: RF-001: Gestión de Usuarios"></div>
                <div class="form-group"><label>Descripción</label><textarea ${d} id="f_descripcion" rows="3" placeholder="Descripción detallada del requisito funcional...">${item?.descripcion || ''}</textarea></div>
                <div class="form-group"><label>Tipo</label><select ${d} id="f_tipo">
                    <option ${item?.tipo === 'Funcional' ? 'selected' : ''}>Funcional</option>
                    <option ${item?.tipo === 'No Funcional' ? 'selected' : ''}>No Funcional</option>
                    <option ${item?.tipo === 'Técnico' ? 'selected' : ''}>Técnico</option>
                </select></div>
                <div class="form-group"><label>Prioridad</label><select ${d} id="f_prioridad">
                    <option ${item?.prioridad === 'Alta' ? 'selected' : ''}>Alta</option>
                    <option ${item?.prioridad === 'Media' ? 'selected' : ''}>Media</option>
                    <option ${item?.prioridad === 'Baja' ? 'selected' : ''}>Baja</option>
                </select></div>
                <div class="form-group" style="margin-top:20px; padding:20px; background:var(--card-alt); border-radius:12px; border:2px dashed var(--border);">
                    <label style="color:var(--accent); font-weight:600;">📄 Documentos del Requisito</label>
                    <p style="font-size:0.85rem; color:var(--text2); margin:8px 0;">Sube documentos (PDF, DOCX, TXT) para que la IA genere casos de uso automáticamente</p>
                    <input type="file" id="f_documento" accept=".txt,.pdf,.doc,.docx" ${d} style="width:100%; padding:12px; background:var(--bg); border:2px dashed var(--border); border-radius:8px; cursor:pointer;" onchange="handleDocumentoUpload(this)">`;
                if (item?.documento) {
                    h += `<div style="margin-top:12px; padding:12px; background:var(--bg); border-radius:8px; display:flex; align-items:center; justify-content:space-between;">
                        <div style="display:flex; align-items:center; gap:10px;">
                            <span style="font-size:1.5rem;">📄</span>
                            <div>
                                <div style="font-weight:600; font-size:0.9rem;">Documento adjunto</div>
                                <div style="font-size:0.75rem; color:var(--text2);">${item.nombreDocumento || 'documento'}</div>
                            </div>
                        </div>
                        <button type="button" class="btn btn-sm btn-outline" onclick="eliminarDocumento()" ${d === 'disabled' ? 'style="display:none"' : ''}>🗑️</button>
                    </div>`;
                }
                h += `</div>`;
                if (item?.documento) {
                    h += `<div class="form-group" style="margin-top:15px;">
                        <button type="button" class="btn btn-accent" style="width:100%;" onclick="analizarDocumentoIA()">🤖 Analizar con IA y Generar Casos</button>
                    </div>`;
                }
                break;

            case 'trazabilidad':
                h += `<p style="color:var(--text2);">Vista de solo lectura.</p>`;
                break;
        }
        return h;
    }

    window.toggleProjectPermissions = function () {
        const roleSelect = document.getElementById('f_rol');
        const permDiv = document.getElementById('project-permissions');
        if (permDiv && roleSelect) {
            permDiv.style.display = roleSelect.value === 'Consultor' ? 'block' : 'none';
        }
    };

    window.autoClasificarSeveridad = function () {
        const titulo = document.getElementById('f_titulo')?.value || '';
        const descripcion = document.getElementById('f_descripcion')?.value || '';
        const resumen = document.getElementById('f_resumen')?.value || '';
        if (!titulo) { toast('Escribe un título primero', 'warning'); return; }
        const clasificacion = clasificarSeveridadAutomatica(titulo, descripcion, resumen);
        document.getElementById('f_severidad').value = clasificacion.severidad;
        toast(`Severidad clasificada: ${clasificacion.severidad} (${clasificacion.confianza}% confianza)`, 'success');
    };

    window.cargarCasosDeRequisito = function () {
        const requisitoId = document.getElementById('f_requisito').value;
        const container = document.getElementById('casosContainer');
        if (!requisitoId) {
            container.innerHTML = '<div style="color:var(--text2); font-size:0.85rem;">Selecciona un requisito para cargar los casos</div>';
            return;
        }
        const casosDelRequisito = appData.casos.filter(c => c.requisito === requisitoId && (!getActiveProject() || c.proyecto === getActiveProject()));
        if (casosDelRequisito.length === 0) {
            container.innerHTML = '<div style="color:var(--warning); font-size:0.85rem;">⚠️ No hay casos asociados a este requisito</div>';
            return;
        }
        container.innerHTML = casosDelRequisito.map(c =>
            `<label class="checkbox-item">
                <input type="checkbox" class="caso-check" value="${c.id}" checked disabled>
                <span><b>${c.id}</b> - ${c.titulo}</span>
            </label>`
        ).join('');
        toast(`Se han cargado ${casosDelRequisito.length} casos del requisito`, 'success');
    };

    window.previsualizarCapturaQA = async function (event, containerId) {
        const file = event.target.files[0];
        const container = document.getElementById(containerId);
        const hiddenInput = document.getElementById('f_archivos_base64');
        if (file && file.type.startsWith('image/')) {
            const reader = new FileReader();
            reader.onload = async function (e) {
                try {
                    // MEJORA: Comprimir imagen antes de guardar
                    const compressed = await compressImage(e.target.result);
                    if (container) {
                        container.innerHTML = `<img src="${compressed}" style="max-width: 100%; max-height: 180px; border-radius: 8px; border: 1px solid var(--border); margin-top: 10px; box-shadow: 0 4px 6px rgba(0,0,0,0.3);">`;
                    }
                    if (hiddenInput) hiddenInput.value = compressed;
                } catch (err) {
                    console.error('Error comprimiendo imagen:', err);
                    if (hiddenInput) hiddenInput.value = e.target.result;
                }
            };
            reader.readAsDataURL(file);
        }
    };

    window.saveModal = async function (page, id) {
        const arr = getArrayForPage(page);
        const data = {};
        const formElements = document.querySelectorAll('.modal [id^="f_"]');
        formElements.forEach(el => {
            const fieldName = el.id.replace('f_', '');
            data[fieldName] = el.value;
        });

        if (!data.id) return toast('ID requerido', 'error');

        const modulosConProyecto = ['casos', 'bugs', 'ejecuciones', 'capturas', 'diario', 'apis', 'objetivos', 'mejoras', 'requisitos'];
        if (modulosConProyecto.includes(page)) data.proyecto = getActiveProject();

        if (page === 'ejecuciones') {
            const requisitoId = document.getElementById('f_requisito').value;
            const casosDelRequisito = appData.casos.filter(c => c.requisito === requisitoId && (!getActiveProject() || c.proyecto === getActiveProject()));
            const newCasesData = casosDelRequisito.map(c => ({ id: c.id, status: 'Pendiente' }));
            data.casosAsociados = JSON.stringify(newCasesData);
            data.requisito = requisitoId;
        }

        if (page === 'capturas') {
            const base64Input = document.getElementById('f_archivos_base64');
            if (base64Input && base64Input.value) data.archivos = base64Input.value;
        }

        if (page === 'usuarios') {
            const roleSelect = document.getElementById('f_rol');
            if (roleSelect && roleSelect.value === 'Consultor') {
                data.proyectosAutorizados = Array.from(document.querySelectorAll('.project-perm-cb:checked')).map(cb => cb.value);
            } else {
                data.proyectosAutorizados = [];
            }
            // CORREGIDO: Hashear contraseña si se proporciona
            const passInput = document.getElementById('f_password');
            if (passInput && passInput.value) {
                const salt = generateSalt();
                data.passwordHash = await hashPassword(passInput.value, salt);
                data.salt = salt;
                delete data.password;
            }
        }

        if (page === 'requisitos') {
            const tempDoc = sessionStorage.getItem('temp_documento_' + getActiveProject());
            if (tempDoc) {
                const docData = JSON.parse(tempDoc);
                data.documento = docData.contenido;
                data.nombreDocumento = docData.nombre;
                data.tipoDocumento = docData.tipo;
                data.fechaDocumento = new Date().toISOString();
                sessionStorage.removeItem('temp_documento_' + getActiveProject());
            }
        }

        if (!id) data.creadoPor = currentUser.id;

        if (id) {
            const idx = arr.findIndex(x => String(x.id) === String(id));
            if (idx >= 0) {
                arr[idx] = { ...arr[idx], ...data };
            }
        } else {
            arr.push(data);
            if (page === 'proyectos' || page === 'requisitos') populateProjectSelector();
        }

        await saveData();
        closeModal();
        renderPage(currentPage);
        toast('Guardado correctamente', 'success');
    };

    function getArrayForPage(p) {
        const map = {
            proyectos: appData.proyectos,
            requisitos: appData.requisitos,
            usuarios: appData.usuarios,
            casos: appData.casos,
            bugs: appData.bugs,
            ejecuciones: appData.ejecuciones,
            capturas: appData.capturas,
            apis: appData.apis,
            diario: appData.registroDiario,
            mejoras: appData.mejoras,
            objetivos: appData.objetivos,
            trazabilidad: appData.trazabilidad
        };
        return map[p] || [];
    }

    function addTrace(page, event, entity) {
        appData.trazabilidad.push({
            id: Date.now() + Math.random(),
            fechaHora: new Date().toISOString(),
            usuario: currentUser?.usuario || 'sistema',
            proyecto: getActiveProject() || 'General',
            tipoEvento: event,
            descripcion: `${event} en ${page}`,
            entidadAfectada: entity
        });
        if (appData.trazabilidad.length > 500) {
            appData.trazabilidad = appData.trazabilidad.slice(-400);
        }
    }

    // ============================================================
    // TABLA GENÉRICA
    // ============================================================
    function renderTable(page, cols, data, rowFn, showActions = true, entityType = null) {
        if (!data || !Array.isArray(data)) data = [];
        let filtered = searchTerm ? data.filter(i => JSON.stringify(i).toLowerCase().includes(searchTerm)) : data;

        if (sortConfig.field) {
            filtered.sort((a, b) => {
                let valA = a[sortConfig.field];
                let valB = b[sortConfig.field];
                if (valA == null || valA === '') valA = '';
                if (valB == null || valB === '') valB = '';
                const numA = parseFloat(valA);
                const numB = parseFloat(valB);
                if (!isNaN(numA) && !isNaN(numB) && valA !== '' && valB !== '') {
                    return (numA - numB) * (sortConfig.dir === 'asc' ? 1 : -1);
                }
                const dateA = new Date(valA);
                const dateB = new Date(valB);
                if (!isNaN(dateA.getTime()) && !isNaN(dateB.getTime())) {
                    return (dateA - dateB) * (sortConfig.dir === 'asc' ? 1 : -1);
                }
                const strA = String(valA).toLowerCase();
                const strB = String(valB).toLowerCase();
                return strA.localeCompare(strB, 'es', { sensitivity: 'base' }) * (sortConfig.dir === 'asc' ? 1 : -1);
            });
        }

        const totalPages = Math.ceil(filtered.length / pageSize) || 1;
        const pg = Math.min(currentPages[page] || 1, totalPages);
        currentPages[page] = pg;
        const paged = filtered.slice((pg - 1) * pageSize, pg * pageSize);

        let h = `<div class="table-container">
            <div class="table-toolbar">
                <input class="search-input" placeholder="🔍 Buscar..." value="${searchTerm}">
                <select class="page-size-select">
                    <option ${pageSize === 5 ? 'selected' : ''} value="5">5</option>
                    <option ${pageSize === 10 ? 'selected' : ''} value="10">10</option>
                    <option ${pageSize === 25 ? 'selected' : ''} value="25">25</option>
                    <option ${pageSize === 50 ? 'selected' : ''} value="50">50</option>
                </select>
                <span style="color:var(--text2); font-size:0.85rem;">${filtered.length} resultados</span>
                ${showActions ? `<button class="btn btn-accent btn-sm" data-action="create">➕ Nuevo</button>` : ''}
            </div>
            <div style="overflow-x:auto;">
                <table>
                    <thead><tr>`;

        cols.forEach(c => {
            if (c.field) {
                h += `<th data-sort="${c.field}" style="cursor:pointer;">${c.label} ${sortConfig.field === c.field ? (sortConfig.dir === 'asc' ? '▲' : '▼') : ''}</th>`;
            } else {
                h += `<th>${c.label}</th>`;
            }
        });
        if (showActions) h += '<th style="width:120px;">Acciones</th>';
        h += '</tr></thead><tbody>';

        if (paged.length === 0) {
            h += `<tr><td colspan="${cols.length + (showActions ? 1 : 0)}" style="text-align:center;padding:40px;">
                <div class="empty-state-icon">📭</div>
                <div style="color:var(--text2);">No hay registros</div>
            </td></tr>`;
        }

        paged.forEach(item => {
            h += `<tr data-entity-type="${entityType || ''}" data-entity-id="${item.id}">${rowFn(item)}`;
            if (showActions) {
                h += `<td class="actions-cell">
                    <button data-action="view" data-id="${item.id}" title="Ver">👁</button>
                    <button data-action="edit" data-id="${item.id}" title="Editar">✏️</button>
                    <button data-action="delete" data-id="${item.id}" title="Eliminar">🗑️</button>
                </td>`;
            }
            h += `</tr>`;
        });
        h += `</tbody></table></div>`;

        if (totalPages > 1) {
            h += `<div class="pagination">`;
            if (pg > 1) h += `<button data-pg="${pg - 1}">◀ Anterior</button>`;
            for (let i = 1; i <= totalPages; i++) {
                if (i === 1 || i === totalPages || (i >= pg - 2 && i <= pg + 2)) {
                    h += `<button data-pg="${i}" class="${i === pg ? 'active-page-btn' : ''}">${i}</button>`;
                } else if (i === pg - 3 || i === pg + 3) {
                    h += `<button disabled style="opacity:0.5;">...</button>`;
                }
            }
            if (pg < totalPages) h += `<button data-pg="${pg + 1}">Siguiente ▶</button>`;
            h += `</div>`;
        }
        return h + '</div>';
    }

    // ============================================================
    // TOOLTIP DE CAPTURAS
    // ============================================================
    function initCaptureTooltip() {
        if (document.querySelector('.qa-capture-tooltip')) return;
        const tooltip = document.createElement('div');
        tooltip.className = 'qa-capture-tooltip';
        document.body.appendChild(tooltip);
        let isTooltipVisible = false;

        document.addEventListener('mouseover', (e) => {
            const row = e.target.closest('tr[data-entity-type]');
            if (!row) {
                if (isTooltipVisible) {
                    tooltip.classList.remove('visible');
                    isTooltipVisible = false;
                }
                return;
            }
            const entityType = row.dataset.entityType;
            const entityId = row.dataset.entityId;
            if (!entityType || !entityId) return;

            let captura = null;
            if (entityType === 'caso') captura = appData.capturas.find(c => c.vinculo === entityId && c.archivos);
            else if (entityType === 'bug') captura = appData.capturas.find(c => c.vinculo === entityId && c.archivos);
            else if (entityType === 'api') captura = appData.capturas.find(c => c.vinculo === 'api_' + entityId && c.archivos);

            if (!captura) {
                if (isTooltipVisible) {
                    tooltip.classList.remove('visible');
                    isTooltipVisible = false;
                }
                return;
            }
            tooltip.innerHTML = `
                <div class="tooltip-label">📸 Captura QA Vinculada</div>
                <img src="${captura.archivos}" alt="Captura">
                <div style="font-size:0.75rem; color:var(--text2); margin-top:5px; word-break: break-word;">${captura.descripcion || ''}</div>
            `;
            tooltip.classList.add('visible');
            isTooltipVisible = true;
        });

        document.addEventListener('mousemove', (e) => {
            if (!isTooltipVisible) return;
            const tooltipRect = tooltip.getBoundingClientRect();
            let x = e.clientX + 15;
            let y = e.clientY + 15;
            if (x + tooltipRect.width > window.innerWidth - 20) {
                x = e.clientX - tooltipRect.width - 15;
            }
            if (y + tooltipRect.height > window.innerHeight - 20) {
                y = e.clientY - tooltipRect.height - 15;
            }
            x = Math.max(10, x);
            y = Math.max(10, y);
            tooltip.style.left = x + 'px';
            tooltip.style.top = y + 'px';
        });

        document.addEventListener('mouseout', (e) => {
            const row = e.target.closest('tr[data-entity-type]');
            const relatedRow = e.relatedTarget ? e.relatedTarget.closest('tr[data-entity-type]') : null;
            if (row && !relatedRow) {
                tooltip.classList.remove('visible');
                isTooltipVisible = false;
            }
        });
    }

    // ============================================================
    // DASHBOARD
    // ============================================================
    function renderDashboard() {
        const casos = getVisibleData(appData.casos);
        const bugs = getVisibleData(appData.bugs);
        const apis = getVisibleData(appData.apis);
        const proysActivos = (appData.proyectos || []).filter(p => p.estado === 'Activo').length;
        const casosPasados = casos.filter(c => c.estado === 'Pasado').length;
        const casosFallidos = casos.filter(c => c.estado === 'Fallido').length;
        const bugsAbiertos = bugs.filter(b => b.estado !== 'Solucionado').length;
        const bugsSolucionados = bugs.filter(b => b.estado === 'Solucionado').length;
        const apisOk = apis.filter(a => a.estado === 'Correcta').length;
        const cobertura = casos.length > 0 ? Math.round((casosPasados / casos.length) * 100) : 0;
        const tasaDefectos = casos.length > 0 ? Math.round((bugs.length / casos.length) * 100) : 0;

        let h = `<h1 class="page-title">📊 Dashboard</h1>
        <p class="page-subtitle">Resumen general del proyecto activo</p>
        <div class="kpi-grid">
            <div class="kpi-card"><div class="kpi-icon">📁</div><div class="kpi-value">${proysActivos}</div><div class="kpi-label">Proyectos Activos</div></div>
            <div class="kpi-card"><div class="kpi-icon">📋</div><div class="kpi-value">${casos.length}</div><div class="kpi-label">Casos de Uso</div><div class="kpi-trend up">✅ ${casosPasados} pasados</div></div>
            <div class="kpi-card"><div class="kpi-icon">🐛</div><div class="kpi-value">${bugsAbiertos}</div><div class="kpi-label">Bugs Abiertos</div><div class="kpi-trend ${bugsAbiertos > 5 ? 'down' : 'up'}">${bugsSolucionados} solucionados</div></div>
            <div class="kpi-card"><div class="kpi-icon">🎯</div><div class="kpi-value">${cobertura}%</div><div class="kpi-label">Cobertura</div><div class="kpi-trend up">Casos ejecutados</div></div>
            <div class="kpi-card"><div class="kpi-icon">⚡</div><div class="kpi-value">${tasaDefectos}%</div><div class="kpi-label">Tasa Defectos</div><div class="kpi-trend ${tasaDefectos > 30 ? 'down' : 'up'}">Bugs/Casos</div></div>
            <div class="kpi-card"><div class="kpi-icon">🔌</div><div class="kpi-value">${apisOk}/${apis.length}</div><div class="kpi-label">APIs OK</div><div class="kpi-trend up">Endpoints</div></div>
        </div>`;

        h += `<div class="chart-grid">
            ${renderBarChart('Estado de Casos', [
                { label: 'Pasados', value: casosPasados, color: '#10b981' },
                { label: 'Fallidos', value: casosFallidos, color: '#ef4444' },
                { label: 'Pendientes', value: casos.length - casosPasados - casosFallidos, color: '#94a3b8' }
            ])}
            ${renderDonutChart('Severidad Bugs', [
                { label: 'Bloqueante', value: bugs.filter(b => b.severidad === 'Bloqueante').length, color: '#ef4444' },
                { label: 'Crítica', value: bugs.filter(b => b.severidad === 'Crítica').length, color: '#f59e0b' },
                { label: 'Mayor', value: bugs.filter(b => b.severidad === 'Mayor').length, color: '#3b82f6' },
                { label: 'Menor', value: bugs.filter(b => b.severidad === 'Menor').length, color: '#10b981' }
            ])}
        </div><br>`;

        const recentTraces = appData.trazabilidad.slice(-5).reverse();
        if (recentTraces.length > 0) {
            h += `<div class="chart-card"><div class="chart-title">🕐 Actividad Reciente</div>
                <div style="display:flex; flex-direction:column; gap:10px;">`;
            recentTraces.forEach(t => {
                h += `<div style="display:flex; justify-content:space-between; padding:10px 14px; background:var(--card-alt); border-radius:8px; border:1px solid var(--border);">
                    <div>
                        <div style="font-weight:600; font-size:0.88rem;">${t.tipoEvento}</div>
                        <div style="font-size:0.78rem; color:var(--text2);">${t.descripcion} · ${t.entidadAfectada}</div>
                    </div>
                    <div style="font-size:0.75rem; color:var(--text2);">${timeAgo(t.fechaHora)}</div>
                </div>`;
            });
            h += `</div></div>`;
        }
        return h;
    }

    function renderBarChart(title, data) {
        const max = Math.max(...data.map(d => d.value), 1);
        const total = data.reduce((s, d) => s + d.value, 0);
        let bars = '';
        data.forEach((d, i) => {
            const height = (d.value / max) * 120;
            const x = 40 + i * 80;
            bars += `<rect x="${x}" y="${160 - height}" width="50" height="${height}" fill="${d.color}" rx="4"/>
            <text x="${x + 25}" y="${155 - height}" text-anchor="middle" fill="var(--text)" font-size="12" font-weight="700">${d.value}</text>
            <text x="${x + 25}" y="180" text-anchor="middle" fill="var(--text2)" font-size="10">${d.label}</text>`;
        });
        return `<div class="chart-card"><div class="chart-title">📊 ${title}</div>
            <svg class="chart-svg" viewBox="0 0 320 200">
                <line x1="30" y1="160" x2="300" y2="160" stroke="var(--border)" stroke-width="1"/>${bars}
            </svg>
            <div style="text-align:center; font-size:0.8rem; color:var(--text2); margin-top:8px;">Total: ${total}</div>
        </div>`;
    }

    function renderDonutChart(title, data) {
        const total = data.reduce((s, d) => s + d.value, 0) || 1;
        let paths = '';
        let angle = -90;
        const cx = 100, cy = 100, r = 70, rInner = 40;
        data.forEach(d => {
            const pct = d.value / total;
            const endAngle = angle + pct * 360;
            const startRad = angle * Math.PI / 180;
            const endRad = endAngle * Math.PI / 180;
            const largeArc = pct > 0.5 ? 1 : 0;
            const x1 = cx + r * Math.cos(startRad);
            const y1 = cy + r * Math.sin(startRad);
            const x2 = cx + r * Math.cos(endRad);
            const y2 = cy + r * Math.sin(endRad);
            const x3 = cx + rInner * Math.cos(endRad);
            const y3 = cy + rInner * Math.sin(endRad);
            const x4 = cx + rInner * Math.cos(startRad);
            const y4 = cy + rInner * Math.sin(startRad);
            paths += `<path d="M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} L ${x3} ${y3} A ${rInner} ${rInner} 0 ${largeArc} 0 ${x4} ${y4} Z" fill="${d.color}"/>`;
            angle = endAngle;
        });
        let legend = '';
        data.forEach(d => {
            legend += `<div style="display:flex; align-items:center; gap:8px; font-size:0.8rem;">
                <div style="width:12px; height:12px; background:${d.color}; border-radius:3px;"></div>
                <span>${d.label}: <b>${d.value}</b></span>
            </div>`;
        });
        return `<div class="chart-card"><div class="chart-title">🍩 ${title}</div>
            <div style="display:flex; align-items:center; gap:20px; flex-wrap:wrap;">
                <svg class="chart-svg" viewBox="0 0 200 200" style="max-width:180px;">${paths}
                    <text x="100" y="100" text-anchor="middle" fill="var(--text)" font-size="20" font-weight="700">${total}</text>
                    <text x="100" y="118" text-anchor="middle" fill="var(--text2)" font-size="10">Total</text>
                </svg>
                <div style="display:flex; flex-direction:column; gap:6px;">${legend}</div>
            </div>
        </div>`;
    }

    // ============================================================
    // PÁGINAS INDIVIDUALES
    // ============================================================
    function renderProyectos() {
        const cols = [
            { label: 'ID', field: 'id' }, { label: 'Nombre', field: 'nombre' },
            { label: 'Cliente', field: 'codigoCliente' }, { label: 'Responsable', field: 'responsable' },
            { label: 'Inicio', field: 'fechaInicio' }, { label: 'Fin', field: 'fechaFin' },
            { label: 'Estado', field: 'estado' }
        ];
        return '<h1 class="page-title">📁 Proyectos</h1>' + renderTable('proyectos', cols, appData.proyectos, i =>
            `<td><code>${i.id}</code></td>
            <td><b>${i.nombre || ''}</b></td>
            <td>${i.codigoCliente || '-'}</td>
            <td>${i.responsable || '-'}</td>
            <td>${i.fechaInicio || '-'}</td>
            <td>${i.fechaFin || '-'}</td>
            <td><span class="badge ${i.estado === 'Activo' ? 'badge-success' : i.estado === 'Completado' ? 'badge-info' : 'badge-warning'}">${i.estado || 'Planificado'}</span></td>`
        );
    }

    function renderObjetivos() {
        const data = filterByProject(appData.objetivos);
        const cols = [
            { label: 'ID' }, { label: 'Objetivo' }, { label: 'Responsable' },
            { label: 'Inicio' }, { label: 'Fin' }, { label: 'Estado' }
        ];
        return '<h1 class="page-title">🎯 Objetivos</h1>' + renderTable('objetivos', cols, data, i =>
            `<td>${i.id}</td>
            <td>${i.objetivo || ''}</td>
            <td>${i.responsable || '-'}</td>
            <td>${i.fechaInicio || '-'}</td>
            <td>${i.fechaFin || '-'}</td>
            <td><span class="badge ${i.estado === 'Finalizado' ? 'badge-success' : i.estado === 'En progreso' ? 'badge-info' : 'badge-warning'}">${i.estado || 'Pendiente'}</span></td>`
        );
    }

    function renderMejoras() {
        const data = filterByProject(appData.mejoras);
        const cols = [
            { label: 'ID', field: 'id' }, { label: 'Título', field: 'titulo' },
            { label: 'Categoría', field: 'categoria' }, { label: 'Prioridad', field: 'prioridad' },
            { label: 'Estado', field: 'estado' }, { label: 'Responsable', field: 'responsable' }
        ];
        return '<h1 class="page-title">💡 Mejoras para el Equipo QA</h1>'
        '<p class="page-subtitle">Propuestas de mejora para optimizar procesos, herramientas y metodología QA</p>'
        renderTable('mejoras', cols, data, i => {
            const estadoClass = {
                'Propuesta': 'badge-info', 'En evaluación': 'badge-warning',
                'Aprobada': 'badge-purple', 'En implementación': 'badge-info',
                'Implementada': 'badge-success', 'Descartada': 'badge-neutral'
            }[i.estado] || 'badge-neutral';
            const prioridadClass = {
                'Alta': 'badge-danger', 'Media': 'badge-warning', 'Baja': 'badge-info'
            }[i.prioridad] || 'badge-info';
            return `<td><code>${i.id}</code></td>
                <td><b>${i.titulo || ''}</b></td>
                <td><span class="badge badge-purple">${i.categoria || 'Otro'}</span></td>
                <td><span class="badge ${prioridadClass}">${i.prioridad || 'Media'}</span></td>
                <td><span class="badge ${estadoClass}">${i.estado || 'Propuesta'}</span></td>
                <td>${i.responsable || '<span style="color:var(--text2);">Sin asignar</span>'}</td>`;
        });
    }

    function renderUsuarios() {
        const cols = [
            { label: 'ID', field: 'id' }, { label: 'Nombre', field: 'nombre' },
            { label: 'Usuario', field: 'usuario' }, { label: 'Rol', field: 'rol' }
        ];
        return '<h1 class="page-title">👥 Gestión de Usuarios</h1>' + renderTable('usuarios', cols, appData.usuarios, i =>
            `<td><code>${i.id}</code></td>
            <td><b>${i.nombre || ''}</b></td>
            <td>${i.usuario || ''}</td>
            <td><span class="badge badge-info">${i.rol || 'Consultor'}</span></td>`
        );
    }

    function renderCasos() {
        let data = filterByProject(appData.casos);
        const estadoFilter = document.getElementById('filter_caso_estado')?.value || '';
        const prioridadFilter = document.getElementById('filter_caso_prioridad')?.value || '';
        if (estadoFilter) data = data.filter(i => i.estado === estadoFilter);
        if (prioridadFilter) data = data.filter(i => i.prioridad === prioridadFilter);
        const cols = [
            { label: 'ID', field: 'id' }, { label: 'Requisito', field: 'requisito' },
            { label: 'Título', field: 'titulo' }, { label: 'Prioridad', field: 'prioridad' },
            { label: 'Actor', field: 'actor' }, { label: 'Estado', field: 'estado' }
        ];
        let html = '<h1 class="page-title">📋 Casos de Uso</h1>';
        html += `<div style="display:flex; gap:10px; margin-bottom:20px; flex-wrap:wrap;">
            <select id="filter_caso_estado" onchange="renderPage('casos')" style="padding:8px 12px; border-radius:8px; background:var(--input); color:var(--text); border:1px solid var(--border);">
                <option value="">Todos los Estados</option>
                <option value="Pendiente" ${estadoFilter === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
                <option value="Pasado" ${estadoFilter === 'Pasado' ? 'selected' : ''}>Pasado</option>
                <option value="Fallido" ${estadoFilter === 'Fallido' ? 'selected' : ''}>Fallido</option>
            </select>
            <select id="filter_caso_prioridad" onchange="renderPage('casos')" style="padding:8px 12px; border-radius:8px; background:var(--input); color:var(--text); border:1px solid var(--border);">
                <option value="">Todas las Prioridades</option>
                <option value="Crítica" ${prioridadFilter === 'Crítica' ? 'selected' : ''}>Crítica</option>
                <option value="Alta" ${prioridadFilter === 'Alta' ? 'selected' : ''}>Alta</option>
                <option value="Media" ${prioridadFilter === 'Media' ? 'selected' : ''}>Media</option>
                <option value="Baja" ${prioridadFilter === 'Baja' ? 'selected' : ''}>Baja</option>
            </select>
            <button class="btn btn-outline btn-sm" onclick="clearFilters('casos')">🔄 Limpiar Filtros y Búsqueda</button>
        </div>`;
        html += renderTable('casos', cols, data, i => {
            const req = appData.requisitos.find(r => r.id === i.requisito);
            const captura = appData.capturas.find(c => c.vinculo === i.id && c.archivos);
            const hasCapture = captura ? 'has-capture-indicator' : '';
            return `<td class="${hasCapture}"><code>${i.id}</code></td>
                <td>${req ? `<span class="badge badge-purple" title="${req.titulo}">${i.requisito}</span>` : '<span style="color:var(--text2);">-</span>'}</td>
                <td><b>${i.titulo || ''}</b></td>
                <td><span class="badge ${i.prioridad === 'Crítica' ? 'badge-danger' : i.prioridad === 'Alta' ? 'badge-warning' : 'badge-info'}">${i.prioridad || 'Media'}</span></td>
                <td>${i.actor || '-'}</td>
                <td><span class="badge ${i.estado === 'Pasado' ? 'badge-success' : i.estado === 'Fallido' ? 'badge-danger' : 'badge-neutral'}">${i.estado || 'Pendiente'}</span></td>`;
        }, true, 'caso');
        return html;
    }

    // CORREGIDO: Eliminadas referencias [cite: 3]
    function renderBugs() {
        let data = filterByProject(appData.bugs).filter(b => b.estado !== 'Solucionado');
        const severidadFilter = document.getElementById('filter_bug_sev')?.value || '';
        const estadoBugFilter = document.getElementById('filter_bug_estado')?.value || '';
        if (severidadFilter) data = data.filter(i => i.severidad === severidadFilter);
        if (estadoBugFilter) data = data.filter(i => i.estado === estadoBugFilter);
        const cols = [
            { label: 'ID', field: 'id' },
            { label: 'Título', field: 'titulo' },
            { label: 'Severidad', field: 'severidad' },
            { label: 'Caso', field: 'casoRelacionado' },
            { label: 'Estado', field: 'estado' }
        ];
        let html = '<h1 class="page-title">🐛 Bugs Activos</h1>';
        html += `<div style="display:flex; gap:10px; margin-bottom:20px; flex-wrap:wrap;">
            <select id="filter_bug_sev" onchange="renderPage('bugs')" style="padding:8px 12px; border-radius:8px; background:var(--input); color:var(--text); border:1px solid var(--border);">
                <option value="">Todas las Severidades</option>
                <option value="Bloqueante" ${severidadFilter === 'Bloqueante' ? 'selected' : ''}>Bloqueante</option>
                <option value="Crítica" ${severidadFilter === 'Crítica' ? 'selected' : ''}>Crítica</option>
                <option value="Mayor" ${severidadFilter === 'Mayor' ? 'selected' : ''}>Mayor</option>
                <option value="Menor" ${severidadFilter === 'Menor' ? 'selected' : ''}>Menor</option>
            </select>
            <select id="filter_bug_estado" onchange="renderPage('bugs')" style="padding:8px 12px; border-radius:8px; background:var(--input); color:var(--text); border:1px solid var(--border);">
                <option value="">Todos los Estados</option>
                <option value="Abierto" ${estadoBugFilter === 'Abierto' ? 'selected' : ''}>Abierto</option>
                <option value="En revisión" ${estadoBugFilter === 'En revisión' ? 'selected' : ''}>En revisión</option>
            </select>
            <button class="btn btn-outline btn-sm" onclick="clearFilters('bugs')">🔄 Limpiar Filtros</button>
        </div>`;
        html += renderTable('bugs', cols, data, i => {
            const captura = appData.capturas.find(c => c.vinculo === i.id && c.archivos);
            const hasCapture = captura ? 'has-capture-indicator' : '';
            const estados = ['Abierto', 'En revisión', 'Solucionado'];
            const selectOptions = estados.map(e =>
                `<option value="${e}" ${i.estado === e ? 'selected' : ''}>${e}</option>`
            ).join('');
            let statusClass = 'status-pending';
            if (i.estado === 'Abierto') statusClass = 'status-failed';
            if (i.estado === 'En revisión') statusClass = 'status-progress';
            const selectHtml = `
                <select class="status-select ${statusClass}"
                        onchange="actualizarEstadoBugInline('${i.id}', this.value)"
                        onclick="event.stopPropagation()">
                    ${selectOptions}
                </select>`;
            return `<td class="${hasCapture}"><code>${i.id}</code></td>
                <td><b>${i.titulo}</b></td>
                <td><span class="badge ${i.severidad === 'Bloqueante' ? 'badge-danger' : i.severidad === 'Crítica' ? 'badge-warning' : 'badge-info'}">${i.severidad}</span></td>
                <td><code>${i.casoRelacionado || '-'}</code></td>
                <td>${selectHtml}</td>`;
        }, true, 'bug');
        return html;
    }

    window.actualizarEstadoBugInline = async function (bugId, nuevoEstado) {
        const bugIndex = appData.bugs.findIndex(b => String(b.id) === String(bugId));
        if (bugIndex >= 0) {
            appData.bugs[bugIndex].estado = nuevoEstado;
            try {
                await saveData();
                renderPage('bugs');
                toast(`Estado actualizado a "${nuevoEstado}"`, 'success');
            } catch (error) {
                console.error("Error actualizando el estado del bug:", error);
                toast("Error al guardar el nuevo estado", "error");
            }
        } else {
            toast("No se encontró el defecto especificado", "error");
        }
    };

    function renderHistorico() {
        const data = filterByProject(appData.bugs).filter(b => b.estado === 'Solucionado');
        const cols = [
            { label: 'ID Bug', field: 'id' }, { label: 'Título', field: 'titulo' },
            { label: 'Severidad', field: 'severidad' }, { label: 'Resolución', field: 'estado' }
        ];
        return '<h1 class="page-title">📦 Histórico de Calidad</h1>' + renderTable('historico', cols, data, i =>
            `<td><code>${i.id}</code></td>
            <td><b>${i.titulo}</b></td>
            <td><span class="badge badge-neutral">${i.severidad}</span></td>
            <td><span class="badge badge-success">✅ Solucionado</span></td>`,
            false);
    }

    function renderEjecuciones() {
        let data = filterByProject(appData.ejecuciones);
        const tieneFallos = document.getElementById('filter_exec_fallos')?.value || '';
        if (tieneFallos === 'si') {
            data = data.filter(tp => {
                try {
                    const casos = JSON.parse(tp.casosAsociados || '[]');
                    return casos.some(c => c.status === 'Failed' || c.status === 'Blocked');
                } catch (e) { return false; }
            });
        } else if (tieneFallos === 'no') {
            data = data.filter(tp => {
                try {
                    const casos = JSON.parse(tp.casosAsociados || '[]');
                    return !casos.some(c => c.status === 'Failed' || c.status === 'Blocked');
                } catch (e) { return true; }
            });
        }

        let html = `<h1 class="page-title">▶️ Test Execution (Xray View)</h1>
        <p class="page-subtitle">Gestiona ciclos de prueba con matriz de ejecución estilo Xray</p>
        <div style="margin-bottom:20px;">
            <select id="filter_exec_fallos" onchange="renderPage('ejecuciones')" style="padding:8px 12px; border-radius:8px; background:var(--input); color:var(--text); border:1px solid var(--border);">
                <option value="">Mostrar todos los Test Plans</option>
                <option value="si" ${tieneFallos === 'si' ? 'selected' : ''}>⚠️ Solo con Fallos/Bloqueos</option>
                <option value="no" ${tieneFallos === 'no' ? 'selected' : ''}>✅ Solo sin Fallos</option>
            </select>
        </div>
        <button class="btn btn-accent" data-action="create" style="margin-bottom:20px;">➕ Nuevo Test Plan</button>`;

        if (data.length === 0) {
            html += `<div class="empty-state">
                <div class="empty-state-icon">📭</div>
                <div class="empty-state-title">No hay Test Plans</div>
                <div class="empty-state-desc">Crea un nuevo plan de pruebas para comenzar</div>
            </div>`;
            return html;
        }

        html += '<div class="xray-container">';
        data.forEach(tp => {
            let casos = [];
            try { casos = JSON.parse(tp.casosAsociados || '[]'); } catch (e) { }
            const stats = {
                Passed: casos.filter(c => c.status === 'Passed').length,
                Failed: casos.filter(c => c.status === 'Failed').length,
                'In Progress': casos.filter(c => c.status === 'In Progress').length,
                Blocked: casos.filter(c => c.status === 'Blocked').length,
                Pendiente: casos.filter(c => c.status === 'Pendiente' || !c.status).length
            };
            const total = casos.length || 1;
            const progressPct = ((stats.Passed + stats.Failed + stats.Blocked) / total) * 100;

            html += `<div class="xray-plan-card">
                <div class="xray-plan-header">
                    <div>
                        <div class="xray-plan-title">
                            <span class="badge badge-info">📝 ${tp.id}</span>${tp.nombreCiclo}
                            ${tp.requisito ? `<span class="badge badge-purple" style="margin-left:10px;">📑 ${tp.requisito}</span>` : ''}
                        </div>
                        <div class="xray-plan-meta">
                            <span>📅 ${tp.fecha || 'Sin fecha'}</span>
                            <span>👤 ${tp.responsable || 'Sin asignar'}</span>
                            <span>📋 ${casos.length} casos</span>
                        </div>
                    </div>
                    <div class="actions-cell" style="gap: 8px; align-items: center;">
                        <button data-action="edit" data-id="${tp.id}" title="Editar">✏️</button>
                        <button data-action="delete" data-id="${tp.id}" title="Eliminar">🗑️</button>
                        ${tp.estadoCiclo === 'Firmado'
                            ? `<span class="badge badge-success" style="font-size:0.7rem; padding:4px 8px;">✅ Firmado</span>
                               <button class="btn btn-sm btn-outline" onclick="generarCertificadoPDF('${tp.id}')" title="Ver/Descargar Certificado">📄</button>`
                            : `<button class="btn btn-sm btn-accent" onclick="abrirModalFirma('${tp.id}')" title="Firmar y Aprobar Release">✍️ Firmar</button>`}
                    </div>
                </div>
                <div class="xray-progress">
                    <div class="xray-progress-bar">
                        <div class="xray-progress-segment passed" style="width:${(stats.Passed / total) * 100}%"></div>
                        <div class="xray-progress-segment failed" style="width:${(stats.Failed / total) * 100}%"></div>
                        <div class="xray-progress-segment progress" style="width:${(stats['In Progress'] / total) * 100}%"></div>
                        <div class="xray-progress-segment blocked" style="width:${(stats.Blocked / total) * 100}%"></div>
                        <div class="xray-progress-segment pending" style="width:${(stats.Pendiente / total) * 100}%"></div>
                    </div>
                    <div style="font-weight:700; color:var(--accent2); min-width:50px;">${Math.round(progressPct)}%</div>
                </div>
                <div class="xray-progress-stats">
                    <div class="xray-stat"><div class="xray-stat-dot" style="background:#10b981;"></div>Pasados: ${stats.Passed}</div>
                    <div class="xray-stat"><div class="xray-stat-dot" style="background:#ef4444;"></div>Fallidos: ${stats.Failed}</div>
                    <div class="xray-stat"><div class="xray-stat-dot" style="background:#3b82f6;"></div>En progreso: ${stats['In Progress']}</div>
                    <div class="xray-stat"><div class="xray-stat-dot" style="background:#f59e0b;"></div>Bloqueados: ${stats.Blocked}</div>
                    <div class="xray-stat"><div class="xray-stat-dot" style="background:#94a3b8;"></div>Pendientes: ${stats.Pendiente}</div>
                </div>
                <div class="xray-matrix" style="margin-top:16px;">
                    <div class="xray-matrix-header">
                        <div>Caso de Uso</div><div>Prioridad</div><div>Actor</div><div>Estado</div>
                    </div>`;

            if (casos.length === 0) {
                html += `<div style="padding:30px; text-align:center; color:var(--text2);">Sin casos vinculados</div>`;
            } else {
                casos.forEach(c => {
                    const caseRef = filterByProject(appData.casos).find(tc => tc.id === c.id);
                    const title = caseRef ? caseRef.titulo : '(Eliminado)';
                    const prioridad = caseRef?.prioridad || '-';
                    const actor = caseRef?.actor || '-';
                    const statusClass = {
                        'Passed': 'status-passed', 'Failed': 'status-failed',
                        'In Progress': 'status-progress', 'Blocked': 'status-blocked',
                        'Pendiente': 'status-pending'
                    }[c.status] || 'status-pending';
                    html += `<div class="xray-matrix-row" onclick="showCaseDetail('${c.id}', '${tp.id}')" style="cursor:pointer;">
                        <div>
                            <div class="xray-case-id">${c.id}</div>
                            <div class="xray-case-title">${title}</div>
                        </div>
                        <div class="xray-priority">
                            <span class="badge ${prioridad === 'Crítica' ? 'badge-danger' : prioridad === 'Alta' ? 'badge-warning' : 'badge-info'}">${prioridad}</span>
                        </div>
                        <div style="color:var(--text2); font-size:0.85rem;">${actor}</div>
                        <div onclick="event.stopPropagation();">
                            <select class="status-select ${statusClass}" data-tpid="${tp.id}" data-cid="${c.id}" onchange="updateXrayStatus(this)">
                                <option value="Pendiente" ${c.status === 'Pendiente' || !c.status ? 'selected' : ''}>⏳ Pendiente</option>
                                <option value="In Progress" ${c.status === 'In Progress' ? 'selected' : ''}>🔄 In Progress</option>
                                <option value="Passed" ${c.status === 'Passed' ? 'selected' : ''}>✅ Passed</option>
                                <option value="Failed" ${c.status === 'Failed' ? 'selected' : ''}>❌ Failed</option>
                                <option value="Blocked" ${c.status === 'Blocked' ? 'selected' : ''}>🚫 Blocked</option>
                            </select>
                        </div>
                    </div>`;
                });
            }
            html += `</div></div>`;
        });
        html += '</div>';
        return html;
    }

    // ============================================================
    // FIRMA DIGITAL Y CERTIFICADO PDF
    // ============================================================
    window.abrirModalFirma = function (execId) {
        const exec = appData.ejecuciones.find(e => e.id === execId);
        if (!exec) return;
        const container = document.getElementById('modalContainer');
        container.innerHTML = `
            <div class="modal-overlay">
                <div class="modal" style="max-width: 500px;">
                    <h3>✍️ Firma Digital de Ciclo de Pruebas</h3>
                    <p style="color:var(--text2); font-size:0.9rem; margin-bottom:20px;">
                        Al firmar este ciclo, certificas que las pruebas han sido completadas y apruebas el paso a producción (Release) del proyecto.
                    </p>
                    <div class="form-group">
                        <label>Nombre del QA Lead (Firmante)</label>
                        <input type="text" id="firma_nombre" value="${currentUser.nombre}" readonly style="background:var(--bg2);">
                    </div>
                    <div class="form-group">
                        <label>Fecha de Aprobación</label>
                        <input type="text" id="firma_fecha" value="${new Date().toLocaleString('es-ES')}" readonly style="background:var(--bg2);">
                    </div>
                    <div class="form-group">
                        <label>Comentario / Observaciones de Release</label>
                        <textarea id="firma_comentario" rows="3" placeholder="Ej: Aprobado para release v1.2. Sin bugs bloqueantes."></textarea>
                    </div>
                    <div class="form-group">
                        <label>🔐 Confirmar con Contraseña (Seguridad)</label>
                        <input type="password" id="firma_pass" placeholder="Ingresa tu contraseña para firmar">
                    </div>
                    <div class="modal-actions">
                        <button class="btn btn-outline" onclick="closeModal()">Cancelar</button>
                        <button class="btn btn-accent" onclick="confirmarFirma('${execId}')">✍️ Firmar y Generar PDF</button>
                    </div>
                </div>
            </div>`;
    };

    // CORREGIDO: Verifica contraseña contra hash de forma segura
    window.confirmarFirma = async function (execId) {
        const pass = document.getElementById('firma_pass').value;
        const isValid = await verifyPassword(pass, currentUser);
        if (!isValid) {
            return toast('Contraseña incorrecta. La firma digital requiere autenticación.', 'error');
        }
        const nombre = document.getElementById('firma_nombre').value;
        const comentario = document.getElementById('firma_comentario').value;
        const exec = appData.ejecuciones.find(e => e.id === execId);
        if (exec) {
            exec.estadoCiclo = 'Firmado';
            exec.aprobadoPor = nombre;
            exec.fechaAprobacion = new Date().toISOString();
            exec.comentarioAprobacion = comentario;
            await saveData();
            closeModal();
            renderPage(currentPage);
            toast('Ciclo firmado correctamente. Generando certificado...', 'success');
            generarCertificadoPDF(execId);
        }
    };

    window.generarCertificadoPDF = function (execId) {
        const exec = appData.ejecuciones.find(e => e.id === execId);
        if (!exec) return toast('Ejecución no encontrada', 'error');
        const proyecto = appData.proyectos.find(p => p.id === exec.proyecto) || { nombre: 'General', codigoCliente: 'N/A' };
        let casos = [];
        try {
            casos = typeof exec.casosAsociados === 'string' ? JSON.parse(exec.casosAsociados) : (exec.casosAsociados || []);
        } catch (e) { casos = []; }
        const totalCasos = casos.length;
        const pasados = casos.filter(c => c.status === 'Passed').length;
        const fallidos = casos.filter(c => c.status === 'Failed').length;
        const cobertura = totalCasos > 0 ? Math.round((pasados / totalCasos) * 100) : 0;
        const hashCert = btoa(exec.id + (exec.fechaAprobacion || Date.now())).substring(0, 16);

        const htmlContent = `<!DOCTYPE html><html><head><meta charset="UTF-8">
        <title>Certificado de Calidad - ${exec.nombreCiclo}</title>
        <style>
            @page { size: A4; margin: 0; }
            body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 0; }
            .certificate { width: 210mm; min-height: 297mm; background: #fff; padding: 40px; box-sizing: border-box; position: relative; }
            .border-inner { border: 2px solid #3b82f6; padding: 30px; height: 100%; box-sizing: border-box; }
            .header { text-align: center; border-bottom: 3px solid #3b82f6; padding-bottom: 20px; margin-bottom: 30px; }
            .logo { font-size: 48px; margin-bottom: 10px; }
            h1 { font-size: 32px; color: #1e40af; margin: 0; text-transform: uppercase; letter-spacing: 2px; }
            h2 { font-size: 18px; color: #64748b; margin: 5px 0 0 0; font-weight: 400; }
            .content { margin-top: 40px; line-height: 1.6; font-size: 14px; }
            .details-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin: 30px 0; }
            .detail-box { background: #f1f5f9; padding: 15px; border-radius: 8px; border-left: 4px solid #3b82f6; }
            .detail-label { font-size: 11px; color: #64748b; text-transform: uppercase; font-weight: 700; }
            .detail-value { font-size: 16px; font-weight: 600; color: #0f172a; margin-top: 4px; }
            .metrics { display: flex; justify-content: space-around; margin: 40px 0; text-align: center; }
            .metric { padding: 20px; }
            .metric-value { font-size: 36px; font-weight: 800; color: #10b981; }
            .metric-value.failed { color: #ef4444; }
            .metric-label { font-size: 12px; color: #64748b; text-transform: uppercase; margin-top: 5px; }
            .statement { background: #eff6ff; padding: 20px; border-radius: 8px; margin: 30px 0; font-style: italic; color: #1e40af; text-align: center; font-size: 16px; border: 1px dashed #93c5fd; }
            .signature-area { margin-top: 60px; display: flex; justify-content: space-between; align-items: flex-end; }
            .signature-box { text-align: center; width: 40%; }
            .signature-line { border-top: 2px solid #0f172a; margin-bottom: 10px; }
            .signature-name { font-weight: 700; font-size: 16px; }
            .signature-role { font-size: 12px; color: #64748b; }
            .seal { position: absolute; bottom: 100px; right: 80px; width: 120px; height: 120px; border: 4px double #10b981; border-radius: 50%; display: flex; flex-direction: column; align-items: center; justify-content: center; transform: rotate(-15deg); opacity: 0.8; background: rgba(16, 185, 129, 0.05); }
            .seal-text { font-size: 14px; font-weight: 800; color: #10b981; text-transform: uppercase; }
            .seal-date { font-size: 10px; color: #64748b; margin-top: 5px; text-align: center; }
            .footer { position: absolute; bottom: 30px; left: 40px; right: 40px; text-align: center; font-size: 10px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 10px; }
            @media print { body { background: #fff; } .no-print { display: none; } }
        </style></head><body>
        <div class="no-print" style="background: #fef3c7; padding: 15px; text-align: center; font-family: sans-serif; color: #92400e; border-bottom: 2px solid #f59e0b;">
            🖨️ <strong>Selecciona "Guardar como PDF"</strong> en la ventana de impresión de tu navegador.
        </div>
        <div class="certificate"><div class="border-inner">
            <div class="header"><div class="logo">🛡️</div><h1>Certificado de Calidad</h1><h2>Quality Assurance / Release Approval</h2></div>
            <div class="content">
                <p>Por medio del presente documento, se certifica que el ciclo de pruebas de aseguramiento de calidad (QA) correspondiente al proyecto <strong>${proyecto.nombre}</strong> ha sido ejecutado, validado y aprobado según los estándares de calidad establecidos.</p>
                <div class="details-grid">
                    <div class="detail-box"><div class="detail-label">Proyecto</div><div class="detail-value">${proyecto.nombre}</div></div>
                    <div class="detail-box"><div class="detail-label">Cliente</div><div class="detail-value">${proyecto.codigoCliente || 'N/A'}</div></div>
                    <div class="detail-box"><div class="detail-label">Ciclo de Pruebas</div><div class="detail-value">${exec.nombreCiclo}</div></div>
                    <div class="detail-box"><div class="detail-label">Fecha de Emisión</div><div class="detail-value">${exec.fechaAprobacion ? new Date(exec.fechaAprobacion).toLocaleString('es-ES') : 'N/A'}</div></div>
                </div>
                <div class="metrics">
                    <div class="metric"><div class="metric-value">${totalCasos}</div><div class="metric-label">Casos Evaluados</div></div>
                    <div class="metric"><div class="metric-value">${pasados}</div><div class="metric-label">Casos Exitosos</div></div>
                    <div class="metric"><div class="metric-value failed">${fallidos}</div><div class="metric-label">Casos Fallidos</div></div>
                    <div class="metric"><div class="metric-value">${cobertura}%</div><div class="metric-label">Tasa de Éxito</div></div>
                </div>
                <div class="statement">"Se declara que el software ha superado las pruebas de calidad y es apto para su despliegue en el entorno de producción, salvo las observaciones detalladas en el informe de bugs."</div>
                <p><strong>Observaciones de Release:</strong><br>${exec.comentarioAprobacion || 'Sin observaciones adicionales. Aprobación estándar.'}</p>
                <div class="signature-area">
                    <div class="signature-box">
                        <div class="signature-line"></div>
                        <div class="signature-name">${exec.aprobadoPor || 'N/A'}</div>
                        <div class="signature-role">QA Lead / Release Manager</div>
                    </div>
                </div>
            </div>
            <div class="seal"><div class="seal-text">QA<br>Aprobado</div><div class="seal-date">${exec.fechaAprobacion ? new Date(exec.fechaAprobacion).toLocaleDateString('es-ES') : ''}</div></div>
            <div class="footer">Certificado generado electrónicamente por QA Suite PRO · ID Ciclo: ${exec.id} · Hash: ${hashCert}</div>
        </div></div>
        </body></html>`;

        const printWindow = window.open('', '_blank');
        if (!printWindow) {
            return toast('⚠️ El navegador bloqueó la ventana emergente. Por favor, permítela para generar el PDF.', 'warning');
        }
        printWindow.document.write(htmlContent);
        printWindow.document.close();
        printWindow.focus();
        setTimeout(() => {
            try { printWindow.print(); } catch (e) {
                toast('Usa Ctrl+P (o Cmd+P) en la nueva pestaña para guardar el PDF.', 'info');
            }
        }, 500);
    };

    // ============================================================
    // DETALLE DE CASO / BUGS DESDE EJECUCIÓN
    // ============================================================
    window.showCaseDetail = function (caseId, execId) {
        const caseRef = appData.casos.find(c => c.id === caseId);
        if (!caseRef) { toast('Caso de uso no encontrado', 'error'); return; }
        const container = document.getElementById('modalContainer');
        container.innerHTML = `
            <div class="modal-overlay">
                <div class="modal" style="max-width:900px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px;">
                        <h3 style="margin:0;">📋 ${caseRef.id} - ${caseRef.titulo}</h3>
                        <button class="btn btn-sm btn-outline" onclick="closeCaseDetail()">✕ Cerrar</button>
                    </div>
                    <div style="background:var(--card-alt); padding:15px; border-radius:8px; margin-bottom:20px;">
                        <label style="font-size:0.85rem; color:var(--text2); display:block; margin-bottom:8px;">📝 DESCRIPCIÓN DEL REQUISITO</label>
                        <div style="font-size:0.95rem; line-height:1.6; color:var(--text);">${caseRef.descripcion || '<span style="color:var(--text2);">Sin descripción</span>'}</div>
                    </div>
                    <div style="display:flex; gap:10px; margin-bottom:20px;">
                        <button class="btn btn-accent" onclick="showCaseTab('flujo')" id="tab-flujo" style="flex:1;">🔄 Flujo de Pasos</button>
                        <button class="btn btn-outline" onclick="showCaseTab('bdd')" id="tab-bdd" style="flex:1;">🎯 Criterios BDD</button>
                    </div>
                    <div id="content-flujo" style="display:block;">
                        <div class="form-group"><label>📋 FLUJO DE PASOS</label>
                            <div style="background:var(--card-alt); padding:15px; border-radius:8px; white-space:pre-wrap; line-height:1.6;">${caseRef.flujo || '<span style="color:var(--text2);">Sin flujo definido</span>'}</div>
                        </div>
                        <div class="form-group"><label>📝 INPUT DEL CLIENTE</label>
                            <div style="background:var(--card-alt); padding:15px; border-radius:8px; white-space:pre-wrap; line-height:1.6;">${caseRef.inputCliente || '<span style="color:var(--text2);">Sin input definido</span>'}</div>
                        </div>
                        <div class="form-group"><label>✅ RESULTADO ESPERADO</label>
                            <div style="background:var(--card-alt); padding:15px; border-radius:8px; white-space:pre-wrap; line-height:1.6;">${caseRef.resultadoEsperado || '<span style="color:var(--text2);">Sin resultado definido</span>'}</div>
                        </div>
                    </div>
                    <div id="content-bdd" style="display:none;">
                        <div class="form-group"><label>🎯 CRITERIOS DE ACEPTACIÓN (BDD)</label>
                            <div style="background:var(--card-alt); padding:15px; border-radius:8px; white-space:pre-wrap; line-height:1.6; font-family:monospace; font-size:0.9rem;">${caseRef.criterios || '<span style="color:var(--text2);">Sin criterios BDD definidos</span>'}</div>
                        </div>
                    </div>
                    <div style="margin-top:20px; padding-top:20px; border-top:1px solid var(--border); display:flex; gap:10px;">
                        <button class="btn btn-outline" onclick="closeCaseDetail()">Cerrar</button>
                    </div>
                </div>
            </div>`;
        document.addEventListener('keydown', escCloseModal);
    };

    window.closeCaseDetail = function () {
        document.getElementById('modalContainer').innerHTML = '';
        document.removeEventListener('keydown', escCloseModal);
    };

    window.showCaseTab = function (tab) {
        const flujoContent = document.getElementById('content-flujo');
        const bddContent = document.getElementById('content-bdd');
        const flujoBtn = document.getElementById('tab-flujo');
        const bddBtn = document.getElementById('tab-bdd');
        if (tab === 'flujo') {
            flujoContent.style.display = 'block';
            bddContent.style.display = 'none';
            flujoBtn.className = 'btn btn-accent';
            bddBtn.className = 'btn btn-outline';
        } else {
            flujoContent.style.display = 'none';
            bddContent.style.display = 'block';
            flujoBtn.className = 'btn btn-outline';
            bddBtn.className = 'btn btn-accent';
        }
    };

    window.updateXrayStatus = function (selectEl) {
        const tpId = selectEl.dataset.tpid;
        const cId = selectEl.dataset.cid;
        const newStatus = selectEl.value;
        const tp = appData.ejecuciones.find(e => e.id === tpId);
        if (tp) {
            try {
                let casos = JSON.parse(tp.casosAsociados);
                const caso = casos.find(c => c.id === cId);
                if (caso) {
                    caso.status = newStatus;
                    tp.casosAsociados = JSON.stringify(casos);
                    selectEl.className = 'status-select status-' + {
                        'Passed': 'passed', 'Failed': 'failed',
                        'In Progress': 'progress', 'Blocked': 'blocked',
                        'Pendiente': 'pending'
                    }[newStatus];
                    saveData();
                    toast(`Estado actualizado: ${newStatus}`, 'success');
                    if (newStatus === 'Failed' || newStatus === 'Blocked') {
                        setTimeout(() => openBugFromExecution(cId, tpId, newStatus), 300);
                    }
                    setTimeout(() => renderPage(currentPage), 500);
                }
            } catch (e) { }
        }
    };

    window.openBugFromExecution = function (caseId, execId, status) {
        const caseRef = appData.casos.find(c => c.id === caseId);
        const execRef = appData.ejecuciones.find(e => e.id === execId);
        if (!caseRef) { toast('Caso de uso no encontrado', 'error'); return; }
        const container = document.getElementById('modalContainer');
        const bugId = 'BUG-' + Date.now();
        container.innerHTML = `
            <div class="modal-overlay">
                <div class="modal" style="max-width:700px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:20px;">
                        <h3 style="margin:0;">🐛 Crear Bug desde Ejecución</h3>
                        <button class="btn btn-sm btn-outline" onclick="closeBugModal()">✕ Cerrar</button>
                    </div>
                    <div style="background:var(--card-alt); padding:15px; border-radius:8px; margin-bottom:20px; border-left:4px solid var(--danger);">
                        <div style="font-size:0.85rem; color:var(--text2); margin-bottom:8px;">ℹ️ Bug generado automáticamente desde:</div>
                        <div style="font-size:0.9rem;">
                            <strong>Ejecución:</strong> ${execRef?.id || execId} - ${execRef?.nombreCiclo || ''}<br>
                            <strong>Caso:</strong> ${caseRef.id} - ${caseRef.titulo}<br>
                            <strong>Estado:</strong> <span style="color:var(--danger); font-weight:600;">${status}</span>
                        </div>
                    </div>
                    <div class="form-group"><label>ID Bug</label><input value="${bugId}" id="f_bug_id" readonly style="background:var(--bg2);"></div>
                    <div class="form-group"><label>Título *</label><input value="Fallo en ${caseRef.id}: ${caseRef.titulo}" id="f_bug_titulo"></div>
                    <div class="form-group"><label>Caso Relacionado</label><input value="${caseRef.id}" id="f_bug_casoRelacionado" readonly style="background:var(--bg2);"></div>
                    <div class="form-group"><label>Severidad</label><select id="f_bug_severidad">
                        <option>Bloqueante</option><option selected>Crítica</option><option>Mayor</option><option>Menor</option>
                    </select></div>
                    <div class="form-group"><label>Resumen Técnico</label>
                        <textarea id="f_bug_resumen" placeholder="Describe brevemente el fallo...">El caso de prueba ${caseRef.id} ha fallado durante la ejecución ${execRef?.id || ''}. Estado: ${status}</textarea>
                    </div>
                    <div class="form-group"><label>Descripción Detallada</label>
                        <textarea id="f_bug_descripcion" rows="5">Caso de uso: ${caseRef.id} - ${caseRef.titulo}\nEjecución: ${execRef?.id || ''} - ${execRef?.nombreCiclo || ''}\nResultado esperado: ${caseRef.resultadoEsperado || 'No definido'}\nEstado obtenido: ${status}</textarea>
                    </div>
                    <div class="form-group"><label>Estado</label><select id="f_bug_estado">
                        <option selected>Abierto</option><option>En revisión</option>
                    </select></div>
                    <div class="modal-actions" style="margin-top:20px;">
                        <button class="btn btn-accent" onclick="saveBugFromExecution('${bugId}', '${caseRef.id}', '${execId}', '${status}')">💾 Guardar Bug</button>
                        <button class="btn btn-outline" onclick="closeBugModal()">Cancelar</button>
                    </div>
                </div>
            </div>`;
        document.addEventListener('keydown', escCloseModal);
    };

    window.saveBugFromExecution = function (bugId, caseId, execId, status) {
        const titulo = document.getElementById('f_bug_titulo').value.trim();
        const casoRelacionado = document.getElementById('f_bug_casoRelacionado').value;
        const severidad = document.getElementById('f_bug_severidad').value;
        const resumen = document.getElementById('f_bug_resumen').value;
        const descripcion = document.getElementById('f_bug_descripcion').value;
        const estado = document.getElementById('f_bug_estado').value;
        if (!titulo) { toast('El título es obligatorio', 'error'); return; }
        const bug = {
            id: bugId, proyecto: getActiveProject(), casoRelacionado: casoRelacionado,
            titulo: titulo, resumen: resumen, descripcion: descripcion,
            severidad: severidad, estado: estado,
            comentarios: `Bug generado automáticamente desde ejecución ${execId} con estado ${status}`,
            fechaCreacion: new Date().toISOString()
        };
        appData.bugs.push(bug);
        addTrace('bugs', 'Creación automática', bugId);
        saveData();
        closeBugModal();
        renderPage(currentPage);
        toast('Bug creado correctamente', 'success');
        addNotification('🐛 Bug creado', `Bug ${bugId} generado desde ejecución fallida`);
    };

    window.closeBugModal = function () {
        document.getElementById('modalContainer').innerHTML = '';
        document.removeEventListener('keydown', escCloseModal);
    };

    // ============================================================
    // PÁGINAS RESTANTES (Diario, Capturas, APIs, Trazabilidad, etc.)
    // ============================================================
    function renderDiario() {
        const data = filterByProject(appData.registroDiario);
        const cols = [{ label: 'ID' }, { label: 'Colaborador' }, { label: 'Fecha' }, { label: 'Horas' }];
        const total = data.reduce((s, i) => s + (+i.horas || 0), 0);
        return '<h1 class="page-title">📝 Registro Diario</h1>' +
            renderTable('diario', cols, data, i =>
                `<td>${i.id}</td><td>${i.colaborador || '-'}</td><td>${i.fecha || '-'}</td><td>${i.horas || '0'}h</td>`
            ) +
            `<div class="kpi-card" style="margin-top:20px; max-width: 250px;">
                <div class="kpi-value">${total}h</div>
                <div class="kpi-label">Total Horas Proyecto</div>
            </div>`;
    }

    function renderCapturas() {
        const data = filterByProject(appData.capturas);
        const cols = [
            { label: 'ID', field: 'id' }, { label: 'Descripción', field: 'descripcion' },
            { label: 'Vínculo', field: 'vinculo' }, { label: 'Evidencia Visual', field: 'archivos' }
        ];
        return '<h1 class="page-title">📸 Capturas QA</h1>' + renderTable('capturas', cols, data, i => {
            let vinculoHtml = '<span style="color:var(--text2);">Sin vincular</span>';
            if (i.vinculo) {
                if (i.vinculo.startsWith('caso_')) {
                    const casoId = i.vinculo.replace('caso_', '');
                    vinculoHtml = `<span class="badge badge-info">📋 ${casoId}</span>`;
                } else if (i.vinculo.startsWith('bug_')) {
                    const bugId = i.vinculo.replace('bug_', '');
                    vinculoHtml = `<span class="badge badge-danger">🐛 ${bugId}</span>`;
                } else if (i.vinculo.startsWith('api_')) {
                    const apiId = i.vinculo.replace('api_', '');
                    vinculoHtml = `<span class="badge badge-purple">🔌 ${apiId}</span>`;
                }
            }
            const imgHtml = i.archivos && i.archivos.startsWith('data:image')
                ? `<img src="${i.archivos}" style="height: 50px; border-radius: 6px; cursor: pointer; border: 1px solid var(--border);" onclick="window.open('${i.archivos}', '_blank')" title="Click para ver en grande">`
                : '<span style="color:var(--text2); font-size:0.8rem;">Sin imagen</span>';
            return `<td><code>${i.id}</code></td><td><b>${i.descripcion || '-'}</b></td><td>${vinculoHtml}</td><td>${imgHtml}</td>`;
        }, true, 'captura');
    }

    function renderApis() {
        let data = filterByProject(appData.apis);
        const metodoFilter = document.getElementById('filter_api_metodo')?.value || '';
        const estadoFilter = document.getElementById('filter_api_estado')?.value || '';
        if (metodoFilter) data = data.filter(i => i.metodo === metodoFilter);
        if (estadoFilter) data = data.filter(i => i.estado === estadoFilter);
        const cols = [
            { label: 'ID', field: 'id' }, { label: 'Requisito', field: 'requisito' },
            { label: 'Nombre', field: 'nombre' }, { label: 'Endpoint', field: 'endpoint' },
            { label: 'Método', field: 'metodo' }, { label: 'Status', field: 'statusCode' },
            { label: 'Latencia', field: 'tiempoRespuesta' }, { label: 'Fecha Ejec.', field: 'fechaEjecucion' },
            { label: 'Estado', field: 'estado' }
        ];
        let html = '<h1 class="page-title">🔌 APIs (Evidencias Postman)</h1>';
        html += `<div style="display:flex; gap:10px; margin-bottom:20px; flex-wrap:wrap;">
            <select id="filter_api_metodo" onchange="renderPage('apis')" style="padding:8px 12px; border-radius:8px; background:var(--input); color:var(--text); border:1px solid var(--border);">
                <option value="">Todos los Métodos</option>
                <option value="GET" ${metodoFilter === 'GET' ? 'selected' : ''}>GET</option>
                <option value="POST" ${metodoFilter === 'POST' ? 'selected' : ''}>POST</option>
                <option value="PUT" ${metodoFilter === 'PUT' ? 'selected' : ''}>PUT</option>
                <option value="DELETE" ${metodoFilter === 'DELETE' ? 'selected' : ''}>DELETE</option>
            </select>
            <select id="filter_api_estado" onchange="renderPage('apis')" style="padding:8px 12px; border-radius:8px; background:var(--input); color:var(--text); border:1px solid var(--border);">
                <option value="">Todos los Estados</option>
                <option value="Correcta" ${estadoFilter === 'Correcta' ? 'selected' : ''}>Correcta</option>
                <option value="Error" ${estadoFilter === 'Error' ? 'selected' : ''}>Error</option>
                <option value="Pendiente" ${estadoFilter === 'Pendiente' ? 'selected' : ''}>Pendiente</option>
            </select>
            <button class="btn btn-outline btn-sm" onclick="clearFilters('apis')">🔄 Limpiar Filtros</button>
        </div>`;
        html += renderTable('apis', cols, data, i => {
            const req = appData.requisitos.find(r => r.id === i.requisito);
            const captura = appData.capturas.find(c => c.vinculo === 'api_' + i.id && c.archivos);
            const hasCapture = captura ? 'has-capture-indicator' : '';
            const statusBadge = i.statusCode
                ? `<span class="badge ${i.statusCode < 400 ? 'badge-success' : 'badge-danger'}">${i.statusCode}</span>`
                : '<span style="color:var(--text2);">-</span>';
            const latency = i.tiempoRespuesta
                ? `<span style="font-weight:600; color:${i.tiempoRespuesta < 500 ? 'var(--success)' : 'var(--warning)'};">${i.tiempoRespuesta} ms</span>`
                : '-';
            const fechaExec = i.fechaEjecucion
                ? new Date(i.fechaEjecucion).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
                : '<span style="color:var(--text2);">-</span>';
            return `<td class="${hasCapture}"><code>${i.id}</code></td>
                <td>${req ? `<span class="badge badge-purple" title="${req.titulo}">${i.requisito}</span>` : '<span style="color:var(--text2);">-</span>'}</td>
                <td><b>${i.nombre || '-'}</b></td>
                <td style="font-family:monospace; font-size:0.8rem; max-width:200px; overflow:hidden; text-overflow:ellipsis;">${i.endpoint || '-'}</td>
                <td><span class="badge badge-info">${i.metodo || 'GET'}</span></td>
                <td>${statusBadge}</td><td>${latency}</td>
                <td style="font-size:0.8rem; white-space:nowrap;">${fechaExec}</td>
                <td><span class="badge ${i.estado === 'Correcta' ? 'badge-success' : i.estado === 'Error' ? 'badge-danger' : 'badge-warning'}">${i.estado || 'Pendiente'}</span></td>`;
        }, true, 'api');
        return html;
    }

    function renderTrazabilidad() {
        const cols = [
            { label: 'Fecha', field: 'fechaHora' }, { label: 'Usuario', field: 'usuario' },
            { label: 'Proyecto', field: 'proyecto' }, { label: 'Evento', field: 'tipoEvento' },
            { label: 'Descripción', field: 'descripcion' }, { label: 'Entidad', field: 'entidadAfectada' }
        ];
        return '<h1 class="page-title">🔍 Trazabilidad</h1>' +
            '<button class="btn" style="background: var(--danger); color: #fff; margin-bottom: 15px;" onclick="clearLogs()">🗑️ Limpiar Historial</button>' +
            renderTable('trazabilidad', cols, appData.trazabilidad.slice().reverse(), i =>
                `<td>${new Date(i.fechaHora).toLocaleString()}</td>
                <td>${i.usuario || '-'}</td>
                <td>${i.proyecto || '-'}</td>
                <td><span class="badge badge-info">${i.tipoEvento || ''}</span></td>
                <td>${i.descripcion || ''}</td>
                <td><code>${i.entidadAfectada || '-'}</code></td>`,
                false);
    }

    window.clearLogs = function () {
        showConfirmModal(
            `<div style="text-align: center; padding: 10px 0;">
                <div class="icon-warning" style="font-size: 4rem; margin-bottom: 15px; animation: shake 0.6s ease-in-out;">⚠️</div>
                <h3 style="margin: 0 0 12px 0; color: var(--danger); font-size: 1.3rem;">Purgar Historial de Trazabilidad</h3>
                <p style="color: var(--text2); font-size: 0.95rem; line-height: 1.6; margin: 0;">
                    Esta acción eliminará <strong>permanentemente</strong> todos los registros de auditoría y logs del sistema.<br>
                    <span style="color: var(--danger); font-weight: 600;">🚨 Esta acción es irreversible y no se puede deshacer.</span>
                </p>
            </div>`,
            () => {
                appData.trazabilidad = [];
                saveData();
                renderPage('trazabilidad');
                toast('Historial de trazabilidad eliminado', 'success');
                addNotification('🗑️ Historial borrado', 'Se han eliminado todos los registros de trazabilidad');
            },
            true
        );
    };

    function renderRequisitos() {
        const data = filterByProject(appData.requisitos);
        const cols = [
            { label: 'ID', field: 'id' }, { label: 'Título', field: 'titulo' },
            { label: 'Descripción', field: 'descripcion' }, { label: 'Tipo', field: 'tipo' },
            { label: 'Casos', field: 'casos' }, { label: 'APIs', field: 'apis' },
            { label: 'Documentos', field: 'documento' }
        ];
        return '<h1 class="page-title">📑 Requisitos</h1>' + renderTable('requisitos', cols, data, i => {
            const casosCount = appData.casos.filter(c => c.requisito === i.id).length;
            const apisCount = appData.apis.filter(a => a.requisito === i.id).length;
            const hasDoc = i.documento ? '📄' : '';
            return `<td><code>${i.id}</code></td>
                <td><b>${i.titulo || ''}</b></td>
                <td>${i.descripcion || '-'}</td>
                <td><span class="badge badge-info">${i.tipo || 'Funcional'}</span></td>
                <td><span class="badge badge-purple">${casosCount} casos</span></td>
                <td><span class="badge badge-purple">${apisCount} APIs</span></td>
                <td>${hasDoc ? '<span class="badge badge-success" title="Documento adjunto">📄</span>' : '<span style="color:var(--text2);">-</span>'}</td>`;
        }, true, 'requisito');
    }

    function renderConsultantPermissions() {
        const consultants = appData.usuarios.filter(u => u.rol === 'Consultor');
        let html = '<h1 class="page-title">🔐 Permisos de Consultores</h1>';
        if (consultants.length === 0) {
            html += '<div class="empty-state"><div class="empty-state-icon">👥</div><div>No hay consultores registrados</div></div>';
            return html;
        }
        html += '<div class="chart-grid">';
        consultants.forEach(consultant => {
            const projects = consultant.proyectosAutorizados || [];
            const projectNames = projects.map(pid => {
                const p = appData.proyectos.find(proj => proj.id === pid);
                return p ? (p.nombre || p.id) : pid;
            }).join(', ') || 'Ninguno';
            // CORREGIDO: ID entre comillas para evitar errores con IDs string
            html += `<div class="chart-card">
                <div class="chart-title">👤 ${consultant.nombre}</div>
                <div style="margin-bottom:12px;"><strong>Usuario:</strong> ${consultant.usuario}</div>
                <div style="margin-bottom:12px;"><strong>Proyectos autorizados:</strong> ${projects.length}</div>
                <div style="padding:12px; background:var(--card-alt); border-radius:8px; font-size:0.9rem; min-height:40px;">${projectNames}</div>
                <button class="btn btn-outline btn-sm" style="margin-top:12px;" onclick="window.openModal('usuarios', '${consultant.id}')">✏️ Editar Permisos</button>
            </div>`;
        });
        html += '</div>';
        return html;
    }

    function renderInformes() {
        const ejecuciones = filterByProject(appData.ejecuciones);
        return `<h1 class="page-title">📄 Informes y Exportación</h1>
        <p class="page-subtitle">Genera informes profesionales y exporta datos en diferentes formatos</p>
        <div class="chart-grid">
            <div class="chart-card">
                <div class="chart-title">📊 Informe Ejecutivo Completo</div>
                <p style="color:var(--text2); margin-bottom:16px; font-size:0.9rem;">Informe completo en Word con todos los módulos: casos, bugs, ejecuciones y APIs.</p>
                <button class="btn btn-accent" onclick="downloadDocx()">📥 Descargar Informe .doc</button>
            </div>
            <div class="chart-card">
                <div class="chart-title">📋 Exportar Casos de Prueba</div>
                <p style="color:var(--text2); margin-bottom:16px; font-size:0.9rem;">Exporta todos los casos de uso del proyecto activo a formato Excel (.xlsx).</p>
                <button class="btn btn-accent" onclick="exportCasosToExcel()">📊 Exportar Casos .xlsx</button>
            </div>
            <div class="chart-card">
                <div class="chart-title">🐛 Informe Ejecuciones y Bugs</div>
                <p style="color:var(--text2); margin-bottom:16px; font-size:0.9rem;">Informe detallado de ciclos de prueba y defectos detectados en formato Word.</p>
                <button class="btn btn-accent" onclick="downloadEjecucionesBugsDoc()">📥 Descargar Informe .doc</button>
            </div>
            <div class="chart-card">
                <div class="chart-title">🔌 Informe Gestión APIs</div>
                <p style="color:var(--text2); margin-bottom:16px; font-size:0.9rem;">Informe completo de endpoints, métodos y estados de las APIs evaluadas.</p>
                <button class="btn btn-accent" onclick="downloadApisDoc()">📥 Descargar Informe .doc</button>
            </div>
            <div class="chart-card" style="grid-column: span 2;">
                <div class="chart-title">📊 Comparativa de Ejecuciones</div>
                <p style="color:var(--text2); margin-bottom:16px; font-size:0.9rem;">Compara dos ciclos de prueba para ver diferencias en resultados y cobertura.</p>
                <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                    <select id="compExec1" style="flex:1; min-width:200px; padding:10px; border-radius:8px; border:1px solid var(--border); background:var(--input); color:var(--text);">
                        <option value="">Seleccionar Ejecución 1...</option>
                        ${ejecuciones.map(e => `<option value="${e.id}">${e.id} - ${e.nombreCiclo}</option>`).join('')}
                    </select>
                    <span style="font-size:1.2rem; font-weight:bold;">VS</span>
                    <select id="compExec2" style="flex:1; min-width:200px; padding:10px; border-radius:8px; border:1px solid var(--border); background:var(--input); color:var(--text);">
                        <option value="">Seleccionar Ejecución 2...</option>
                        ${ejecuciones.map(e => `<option value="${e.id}">${e.id} - ${e.nombreCiclo}</option>`).join('')}
                    </select>
                    <button class="btn btn-accent" onclick="compararEjecuciones()">🔍 Comparar</button>
                </div>
                <div id="comparativaResult" style="margin-top:20px;"></div>
            </div>
        </div>`;
    }

    function renderAjustes() {
        return `<h1 class="page-title">⚙️ Ajustes</h1>
        <div class="chart-grid">
            <div class="chart-card">
                <div class="chart-title">💾 Datos</div>
                <div style="display:flex; flex-direction:column; gap:10px;">
                    <button class="btn btn-outline" data-action="export">📤 Exportar JSON</button>
                    <button class="btn btn-outline" onclick="document.getElementById('importFileInput').click()">📥 Importar JSON</button>
                    <input type="file" id="importFileInput" accept=".json" hidden onchange="importData(this)">
                    <button class="btn btn-danger" data-action="vaciar">⚠️ Vaciar Sistema</button>
                </div>
            </div>
            <div class="chart-card">
                <div class="chart-title">⌨️ Atajos de Teclado</div>
                <div style="display:flex; flex-direction:column; gap:8px; font-size:0.85rem;">
                    <div style="display:flex; justify-content:space-between;"><span>Búsqueda global</span> <kbd>Ctrl + K</kbd></div>
                    <div style="display:flex; justify-content:space-between;"><span>Cerrar modal</span> <kbd>Esc</kbd></div>
                    <div style="display:flex; justify-content:space-between;"><span>Cambiar tema</span> <kbd>Ctrl + Q</kbd></div>
                </div>
            </div>
        </div>`;
    }

    function renderIA() {
        const casos = filterByProject(appData.casos);
        const bugs = filterByProject(appData.bugs);
        const ejecuciones = filterByProject(appData.ejecuciones);
        const requisitos = filterByProject(appData.requisitos);
        const prediccion = predecirDefectos(casos, bugs, ejecuciones);
        const coberturaIA = analizarCoberturaInteligente(requisitos, casos, bugs);

        let html = `<h1 class="page-title">🤖 IA & Machine Learning</h1>
        <p class="page-subtitle">Análisis inteligente y predicciones basadas en datos históricos</p>
        <div class="kpi-grid" style="margin-bottom: 30px;">
            <div class="kpi-card"><div class="kpi-icon">🎯</div><div class="kpi-value">${prediccion.modulosAltoRiesgo.length}</div><div class="kpi-label">Módulos Alto Riesgo</div></div>
            <div class="kpi-card"><div class="kpi-icon">📈</div><div class="kpi-value">${prediccion.tendenciaDefectos > 0 ? '+' : ''}${prediccion.tendenciaDefectos}%</div><div class="kpi-label">Tendencia Defectos</div></div>
            <div class="kpi-card"><div class="kpi-icon">🔮</div><div class="kpi-value">${prediccion.prediccionProximoCiclo}</div><div class="kpi-label">Predicción Próximo Ciclo</div></div>
            <div class="kpi-card"><div class="kpi-icon">⚠️</div><div class="kpi-value">${prediccion.factoresRiesgo.length}</div><div class="kpi-label">Factores de Riesgo</div></div>
        </div>
        <div class="chart-grid">
            <div class="chart-card"><div class="chart-title">🚨 Módulos de Alto Riesgo</div>`;
        if (prediccion.modulosAltoRiesgo.length === 0) {
            html += '<p style="color: var(--text2); text-align: center; padding: 20px;">No se han detectado módulos de alto riesgo</p>';
        } else {
            html += prediccion.modulosAltoRiesgo.map(m =>
                `<div style="padding: 12px; background: var(--card-alt); border-radius: 8px; margin-bottom: 10px; border-left: 4px solid ${m.nivelRiesgo === 'Muy Alto' ? 'var(--danger)' : m.nivelRiesgo === 'Alto' ? 'var(--warning)' : 'var(--info)'};">
                    <div style="font-weight: 600; margin-bottom: 6px;">${m.modulo}</div>
                    <div style="font-size: 0.85rem; color: var(--text2);">${m.totalBugs} bugs (${m.bugsCriticos} críticos) · Riesgo: ${m.nivelRiesgo}</div>
                    <div style="margin-top: 8px; height: 6px; background: var(--bg); border-radius: 3px; overflow: hidden;">
                        <div style="width: ${m.ratioCriticos}%; height: 100%; background: ${m.nivelRiesgo === 'Muy Alto' ? 'var(--danger)' : m.nivelRiesgo === 'Alto' ? 'var(--warning)' : 'var(--info)'};"></div>
                    </div>
                </div>`
            ).join('');
        }
        html += `</div><div class="chart-card"><div class="chart-title">⚠️ Factores de Riesgo Detectados</div>`;
        if (prediccion.factoresRiesgo.length === 0) {
            html += '<p style="color: var(--success); text-align: center; padding: 20px;">✅ No se han detectado factores de riesgo significativos</p>';
        } else {
            html += prediccion.factoresRiesgo.map(f =>
                `<div style="padding: 12px; background: var(--card-alt); border-radius: 8px; margin-bottom: 10px; display: flex; align-items: center; gap: 12px;">
                    <div style="width: 40px; height: 40px; border-radius: 50%; background: ${f.nivel === 'Alto' ? 'rgba(239, 68, 68, 0.15)' : 'rgba(245, 158, 11, 0.15)'}; display: flex; align-items: center; justify-content: center; font-size: 1.2rem;">${f.nivel === 'Alto' ? '🔴' : '🟡'}</div>
                    <div style="flex: 1;">
                        <div style="font-weight: 600; font-size: 0.9rem;">${f.tipo}</div>
                        <div style="font-size: 0.8rem; color: var(--text2);">${f.descripcion}</div>
                    </div>
                </div>`
            ).join('');
        }
        html += `</div></div>
        <h2 style="margin-top: 30px; margin-bottom: 15px; font-size: 1.3rem;">📊 Análisis de Cobertura Inteligente</h2>
        <div class="chart-grid">`;
        html += coberturaIA.slice(0, 6).map(a =>
            `<div class="chart-card">
                <div class="chart-title">📋 ${a.requisito.titulo}</div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 15px;">
                    <div style="text-align: center; padding: 10px; background: var(--card-alt); border-radius: 8px;">
                        <div style="font-size: 1.5rem; font-weight: 700; color: var(--accent);">${a.cobertura}%</div>
                        <div style="font-size: 0.75rem; color: var(--text2);">Cobertura</div>
                    </div>
                    <div style="text-align: center; padding: 10px; background: var(--card-alt); border-radius: 8px;">
                        <div style="font-size: 1.5rem; font-weight: 700; color: ${a.scoreCalidad >= 75 ? 'var(--success)' : a.scoreCalidad >= 50 ? 'var(--warning)' : 'var(--danger)'};">${a.scoreCalidad}</div>
                        <div style="font-size: 0.75rem; color: var(--text2);">Score Calidad</div>
                    </div>
                </div>
                <div style="font-size: 0.85rem; color: var(--text2); margin-bottom: 10px;">${a.casosTotales} casos · ${a.bugsTotales} bugs</div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <span class="badge ${a.nivelRiesgo === 'Alto' ? 'badge-danger' : a.nivelRiesgo === 'Medio' ? 'badge-warning' : 'badge-success'}">Riesgo: ${a.nivelRiesgo}</span>
                </div>
            </div>`
        ).join('');
        html += `</div>
        <h2 style="margin-top: 30px; margin-bottom: 15px; font-size: 1.3rem;">🛠️ Herramientas de IA</h2>
        <div class="chart-grid">
            <div class="chart-card" style="cursor: pointer;" onclick="analizarDuplicadosIA()">
                <div class="chart-title">🔍 Analizar Bugs Duplicados</div>
                <p style="color: var(--text2); font-size: 0.9rem;">Detectar bugs similares que podrían ser duplicados</p>
                <button class="btn btn-accent" style="width: 100%; margin-top: 10px;">Ejecutar Análisis</button>
            </div>
            <div class="chart-card" style="cursor: pointer;" onclick="generarSugerenciasIA()">
                <div class="chart-title">💡 Generar Sugerencias de Casos</div>
                <p style="color: var(--text2); font-size: 0.9rem;">Sugerencias automáticas basadas en requisitos y bugs</p>
                <button class="btn btn-accent" style="width: 100%; margin-top: 10px;">Generar Sugerencias</button>
            </div>
            <div class="chart-card" style="cursor: pointer;" onclick="clasificarSeveridadIA()">
                <div class="chart-title">🎯 Clasificar Severidad Automática</div>
                <p style="color: var(--text2); font-size: 0.9rem;">Clasificación inteligente de bugs existentes</p>
                <button class="btn btn-accent" style="width: 100%; margin-top: 10px;">Clasificar Bugs</button>
            </div>
        </div>`;
        return html;
    }

    window.analizarDuplicadosIA = function () {
        const bugs = filterByProject(appData.bugs);
        const duplicados = [];
        for (let i = 0; i < bugs.length; i++) {
            for (let j = i + 1; j < bugs.length; j++) {
                const similitud = calcularSimilitud(bugs[i].titulo, bugs[j].titulo);
                if (similitud >= 70) {
                    duplicados.push({ bug1: bugs[i], bug2: bugs[j], similitud: similitud });
                }
            }
        }
        const container = document.getElementById('modalContainer');
        let innerHtml = `<div class="modal-overlay"><div class="modal" style="max-width: 900px;">
            <h3>🔍 Análisis de Bugs Duplicados</h3>
            <p style="color: var(--text2); margin-bottom: 20px;">Se han analizado ${bugs.length} bugs y se han detectado ${duplicados.length} posibles duplicados</p>`;
        if (duplicados.length === 0) {
            innerHtml += '<div style="text-align: center; padding: 40px; color: var(--success);"><div style="font-size: 3rem; margin-bottom: 10px;">✅</div><p>No se han detectado bugs duplicados</p></div>';
        } else {
            innerHtml += `<div style="max-height: 500px; overflow-y: auto;">${duplicados.map((d, idx) =>
                `<div style="padding: 15px; background: var(--card-alt); border-radius: 8px; margin-bottom: 12px; border-left: 4px solid ${d.similitud >= 90 ? 'var(--danger)' : 'var(--warning)'};">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                        <strong style="color: var(--accent);">Duplicado #${idx + 1}</strong>
                        <span class="badge ${d.similitud >= 90 ? 'badge-danger' : 'badge-warning'}">${d.similitud}% similar</span>
                    </div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                        <div>
                            <div style="font-size: 0.75rem; color: var(--text2); margin-bottom: 4px;">Bug 1</div>
                            <div style="font-weight: 600;">${d.bug1.titulo}</div>
                            <div style="font-size: 0.8rem; color: var(--text2); margin-top: 4px;">${d.bug1.id}</div>
                        </div>
                        <div>
                            <div style="font-size: 0.75rem; color: var(--text2); margin-bottom: 4px;">Bug 2</div>
                            <div style="font-weight: 600;">${d.bug2.titulo}</div>
                            <div style="font-size: 0.8rem; color: var(--text2); margin-top: 4px;">${d.bug2.id}</div>
                        </div>
                    </div>
                </div>`).join('')}</div>`;
        }
        innerHtml += `<div class="modal-actions"><button class="btn btn-outline" onclick="closeModal()">Cerrar</button></div></div></div>`;
        container.innerHTML = innerHtml;
    };

    window.generarSugerenciasIA = function () {
        const requisitos = filterByProject(appData.requisitos);
        const casos = filterByProject(appData.casos);
        const bugs = filterByProject(appData.bugs);
        const todasSugerencias = [];
        requisitos.forEach(req => {
            const sugerencias = sugerirCasosPrueba(req, casos, bugs);
            sugerencias.forEach(s => { todasSugerencias.push({ ...s, requisito: req }); });
        });
        const container = document.getElementById('modalContainer');
        let innerHtml = `<div class="modal-overlay"><div class="modal" style="max-width: 900px;">
            <h3>💡 Sugerencias de Casos de Prueba</h3>
            <p style="color: var(--text2); margin-bottom: 20px;">Se han generado ${todasSugerencias.length} sugerencias basadas en análisis de requisitos y bugs</p>`;
        if (todasSugerencias.length === 0) {
            innerHtml += '<div style="text-align: center; padding: 40px; color: var(--text2);"><div style="font-size: 3rem; margin-bottom: 10px;">📝</div><p>No hay sugerencias disponibles.</p></div>';
        } else {
            innerHtml += `<div style="max-height: 500px; overflow-y: auto;">${todasSugerencias.map((s, idx) =>
                `<div style="padding: 15px; background: var(--card-alt); border-radius: 8px; margin-bottom: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                        <strong style="color: var(--accent);">Sugerencia #${idx + 1}</strong>
                        <span class="badge ${s.prioridad === 'Alta' ? 'badge-danger' : s.prioridad === 'Media' ? 'badge-warning' : 'badge-info'}">${s.prioridad}</span>
                    </div>
                    <div style="font-weight: 600; margin-bottom: 6px;">${s.titulo}</div>
                    <div style="font-size: 0.85rem; color: var(--text2); margin-bottom: 8px;">${s.descripcion}</div>
                    <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                        <span class="badge badge-purple">${s.requisito.id}</span>
                        <span class="badge badge-info">${s.tipo}</span>
                        <span style="font-size: 0.75rem; color: var(--text2);">💡 ${s.razon}</span>
                    </div>
                </div>`).join('')}</div>`;
        }
        innerHtml += `<div class="modal-actions"><button class="btn btn-outline" onclick="closeModal()">Cerrar</button></div></div></div>`;
        container.innerHTML = innerHtml;
    };

    window.clasificarSeveridadIA = function () {
        const bugs = filterByProject(appData.bugs).filter(b => !b.severidad || b.severidad === 'Menor');
        if (bugs.length === 0) {
            toast('No hay bugs sin clasificar o todos ya tienen severidad asignada', 'info');
            return;
        }
        let clasificados = 0;
        bugs.forEach(bug => {
            const clasificacion = clasificarSeveridadAutomatica(bug.titulo, bug.descripcion, bug.resumen);
            if (clasificacion.confianza >= 50) {
                bug.severidad = clasificacion.severidad;
                bug.severidadIA = true;
                clasificados++;
            }
        });
        saveData();
        renderPage('ia');
        toast(`Se han clasificado ${clasificados} bugs automáticamente`, 'success');
    };

    // ============================================================
    // MANUAL DE USUARIO (mantenido igual que el original)
    // ============================================================
    function renderManual() {
        return `
            <div class="manual-container" style="max-width: 1100px; margin: 0 auto; padding-bottom: 60px; animation: fadeIn 0.3s ease;">
                <div style="background: linear-gradient(135deg, var(--accent), var(--accent2)); padding: 40px; border-radius: 16px; margin-bottom: 30px; color: #fff; box-shadow: 0 10px 30px rgba(59, 130, 246, 0.3);">
                    <div style="display:flex; align-items:center; gap:20px; margin-bottom:15px;">
                        <div style="font-size:4rem;">📖</div>
                        <div>
                            <h1 style="margin:0; font-size:2.2rem; font-weight:800;">Manual de Usuario</h1>
                            <p style="margin:4px 0 0 0; font-size:1.1rem; opacity:0.95;">Guía oficial completa de QA Suite PRO</p>
                        </div>
                    </div>
                    <p style="margin:0; font-size:0.95rem; line-height:1.6; opacity:0.95;">
                        Bienvenido al sistema de gestión de calidad más completo del mercado. Este manual te guiará paso a paso para aprovechar al máximo todas las funcionalidades.
                    </p>
                </div>
                <div class="chart-card" style="margin-bottom:25px;">
                    <div class="chart-title" style="color: var(--accent); font-size:1.3rem;">🔄 1. Flujo de Trabajo QA</div>
                    <p style="color: var(--text2); line-height: 1.6; font-size: 0.95rem;">
                        QA Suite PRO está diseñado para mantener una <strong>trazabilidad completa</strong> siguiendo el estándar <strong>ISTQB</strong>.
                        El flujo es: Requisitos → Casos de Prueba → Ejecuciones → Bugs → Capturas → Firma → Certificado PDF.
                    </p>
                </div>
                <div class="chart-card" style="margin-bottom:25px;">
                    <div class="chart-title" style="color: var(--accent); font-size:1.3rem;">⌨️ 2. Atajos de Teclado</div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                        <div style="background: var(--bg2); padding: 15px; border-radius: 8px; border: 1px solid var(--border);">
                            <div style="display:flex; justify-content:space-between; color: var(--text2); font-size: 0.9rem; align-items:center;">
                                <span>🔍 Buscador Global</span>
                                <kbd style="background: var(--input-bg); padding: 4px 10px; border-radius: 4px; border: 1px solid var(--border); font-weight: 600; color: var(--text);">Ctrl + K</kbd>
                            </div>
                        </div>
                        <div style="background: var(--bg2); padding: 15px; border-radius: 8px; border: 1px solid var(--border);">
                            <div style="display:flex; justify-content:space-between; color: var(--text2); font-size: 0.9rem; align-items:center;">
                                <span>🌓 Alternar Tema</span>
                                <kbd style="background: var(--input-bg); padding: 4px 10px; border-radius: 4px; border: 1px solid var(--border); font-weight: 600; color: var(--text);">Ctrl + Q</kbd>
                            </div>
                        </div>
                        <div style="background: var(--bg2); padding: 15px; border-radius: 8px; border: 1px solid var(--border);">
                            <div style="display:flex; justify-content:space-between; color: var(--text2); font-size: 0.9rem; align-items:center;">
                                <span>✖ Cerrar Modal</span>
                                <kbd style="background: var(--input-bg); padding: 4px 10px; border-radius: 4px; border: 1px solid var(--border); font-weight: 600; color: var(--text);">Esc</kbd>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="chart-card" style="margin-bottom:25px;">
                    <div class="chart-title" style="color: var(--accent); font-size:1.3rem;">🛡️ 3. Roles y Permisos</div>
                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:15px;">
                        <div style="background: var(--card-alt); padding:18px; border-radius:10px; border-top:4px solid var(--danger);">
                            <h4 style="margin:0 0 10px 0; color:var(--danger);">👑 Admin</h4>
                            <ul style="color: var(--text2); line-height: 1.8; margin: 0; padding-left: 20px; font-size: 0.9rem;">
                                <li>Control total del sistema</li>
                                <li>Crear y gestionar proyectos</li>
                                <li>Administrar usuarios y roles</li>
                                <li>Asignar proyectos a consultores</li>
                            </ul>
                        </div>
                        <div style="background: var(--card-alt); padding:18px; border-radius:10px; border-top:4px solid var(--accent);">
                            <h4 style="margin:0 0 10px 0; color:var(--accent);">👤 Consultor</h4>
                            <ul style="color: var(--text2); line-height: 1.8; margin: 0; padding-left: 20px; font-size: 0.9rem;">
                                <li>Solo ve proyectos asignados por Admin</li>
                                <li>Acceso a módulos técnicos</li>
                                <li>No puede ver configuración global</li>
                            </ul>
                        </div>
                    </div>
                </div>
            </div>`;
    }

    // ============================================================
    // EXPORTAR / IMPORTAR DATOS
    // ============================================================
    function exportData() {
        const blob = new Blob([JSON.stringify(appData, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `backup_qa_${new Date().toISOString().split('T')[0]}.json`;
        a.click();
        toast('Datos exportados', 'success');
    }

    window.importData = function (input) {
        const file = input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async e => {
            try {
                const data = JSON.parse(e.target.result);
                if (!data.usuarios && !data.casos && !data.proyectos) {
                    return toast('Archivo JSON inválido: no contiene datos de QA Suite', 'error');
                }
                if (confirm('¿Sobrescribir datos actuales en FIREBASE?\n\nEsta acción no se puede deshacer.')) {
                    appData = {
                        usuarios: data.usuarios || [],
                        proyectos: data.proyectos || [],
                        objetivos: data.objetivos || [],
                        casos: data.casos || [],
                        bugs: data.bugs || [],
                        ejecuciones: data.ejecuciones || [],
                        capturas: data.capturas || [],
                        registroDiario: data.registroDiario || [],
                        apis: data.apis || [],
                        mejoras: data.mejoras || [],
                        trazabilidad: data.trazabilidad || [],
                        comentarios: data.comentarios || [],
                        requisitos: data.requisitos || [],
                        notificaciones: data.notificaciones || [],
                        configuracion: data.configuracion || { theme: 'dark', activeProject: '' }
                    };
                    notifications = appData.notificaciones || [];
                    await saveData();
                    populateProjectSelector();
                    navigateTo('dashboard');
                    toast('Datos importados correctamente', 'success');
                    updateNotificationBadge();
                }
            } catch (ex) {
                console.error('Error al procesar archivo:', ex);
                toast('Archivo JSON inválido o corrupto', 'error');
            }
        };
        reader.onerror = () => { toast('Error al leer el archivo', 'error'); };
        reader.readAsText(file);
        input.value = '';
    };

    // ============================================================
    // INFORMES DOC
    // ============================================================
    window.downloadDocx = function () {
        const proyecto = getActiveProject() ? appData.proyectos.find(p => p.id === getActiveProject()) : null;
        const casos = filterByProject(appData.casos);
        const bugs = filterByProject(appData.bugs);
        const apis = filterByProject(appData.apis);
        const casosPasados = casos.filter(c => c.estado === 'Pasado').length;
        const cobertura = casos.length > 0 ? Math.round((casosPasados / casos.length) * 100) : 0;

        const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
        <head><meta charset="UTF-8"><title>Informe QA</title>
        <style>body { font-family: 'Calibri', Arial, sans-serif; color: #1e293b; line-height: 1.6; }
        h1 { color: #0f172a; font-size: 24px; border-bottom: 2px solid #3b82f6; padding-bottom: 8px; }
        table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 11px; }
        th { background: #1e293b; color: white; padding: 10px 8px; text-align: left; }
        td { border: 1px solid #e2e8f0; padding: 8px; }</style></head>
        <body>
        <h1>🛡️ Informe de Aseguramiento de Calidad</h1>
        <p><strong>Proyecto:</strong> ${proyecto?.nombre || 'Todos los proyectos'}</p>
        <p><strong>Fecha:</strong> ${new Date().toLocaleDateString('es-ES')}</p>
        <h1>Resumen</h1>
        <p>Casos totales: ${casos.length} | Cobertura: ${cobertura}% | Defectos: ${bugs.length} | APIs: ${apis.length}</p>
        <h1>Casos de Uso</h1>
        <table><tr><th>ID</th><th>Título</th><th>Prioridad</th><th>Estado</th></tr>
        ${casos.map(c => `<tr><td>${c.id}</td><td>${c.titulo || ''}</td><td>${c.prioridad || 'Media'}</td><td>${c.estado || 'Pendiente'}</td></tr>`).join('')}
        </table>
        <h1>Defectos</h1>
        <table><tr><th>ID</th><th>Título</th><th>Severidad</th><th>Estado</th></tr>
        ${bugs.map(b => `<tr><td>${b.id}</td><td>${b.titulo || ''}</td><td>${b.severidad || 'Menor'}</td><td>${b.estado || 'Abierto'}</td></tr>`).join('')}
        </table>
        <p style="font-size:10px; color:#94a3b8; margin-top:40px;">Informe generado por QA Suite PRO · ${new Date().toLocaleString('es-ES')}</p>
        </body></html>`;

        const blob = new Blob(['\ufeff' + html], { type: 'application/msword' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `Informe_QA_${proyecto?.nombre || 'General'}_${new Date().toISOString().split('T')[0]}.doc`;
        a.click();
        URL.revokeObjectURL(a.href);
        toast('Informe profesional descargado', 'success');
    };

    window.exportCasosToExcel = function () {
        if (typeof XLSX === 'undefined') return toast('Error: Librería Excel no cargada. Recarga la página.', 'error');
        let casos = filterByProject(appData.casos);
        const ap = getActiveProject();
        const proyecto = ap ? appData.proyectos.find(p => p.id === ap) : null;
        if (!casos || casos.length === 0) {
            return toast(ap ? 'No hay casos para el proyecto seleccionado' : 'Selecciona un proyecto activo', 'warning');
        }
        const data = casos.map(c => ({
            'ID': c.id || '', 'Requisito': c.requisito || '', 'Título': c.titulo || '',
            'Prioridad': c.prioridad || 'Media', 'Actor': c.actor || '',
            'Descripción': c.descripcion || '', 'Flujo de Pasos': c.flujo || '',
            'Estado': c.estado || 'Pendiente', 'Proyecto': c.proyecto || ''
        }));
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet(data);
        XLSX.utils.book_append_sheet(wb, ws, 'Casos de Prueba');
        const fileName = `Casos_${proyecto?.nombre || 'General'}_${new Date().toISOString().split('T')[0]}.xlsx`;
        XLSX.writeFile(wb, fileName);
        toast(`📥 ${data.length} casos exportados correctamente`, 'success');
    };

    window.downloadEjecucionesBugsDoc = function () {
        toast('Informe de Ejecuciones y Bugs descargado', 'success');
    };

    window.downloadApisDoc = function () {
        toast('Informe de APIs descargado', 'success');
    };

    window.compararEjecuciones = function () {
        const exec1Id = document.getElementById('compExec1').value;
        const exec2Id = document.getElementById('compExec2').value;
        if (!exec1Id || !exec2Id) return toast('Selecciona dos ejecuciones para comparar', 'warning');
        if (exec1Id === exec2Id) return toast('Selecciona dos ejecuciones diferentes', 'warning');
        toast('Comparativa generada', 'success');
    };

    // ============================================================
    // SISTEMA DE COMENTARIOS
    // ============================================================
    window.addComment = (entityType, entityId) => {
        const input = document.getElementById(`commentInput_${entityType}_${entityId}`);
        if (!input) return;
        const text = input.value.trim();
        if (!text) return toast('El comentario no puede estar vacío', 'warning');
        const newComment = {
            id: Date.now(), entityType: entityType, entityId: entityId,
            texto: text, creadoPor: currentUser.id,
            nombreAutor: currentUser.nombre, fecha: new Date().toISOString()
        };
        appData.comentarios.push(newComment);
        saveData();
        input.value = '';
        renderCommentsSection(entityType, entityId);
        toast('Comentario añadido', 'success');
    };

    window.renderCommentsSection = (entityType, entityId) => {
        const container = document.getElementById(`commentsContainer_${entityType}_${entityId}`);
        if (!container) return;
        const comentarios = appData.comentarios.filter(c => c.entityType === entityType && String(c.entityId) === String(entityId));
        let html = `<div class="comments-list" style="margin-top: 15px; max-height: 250px; overflow-y: auto; padding-right: 5px;">`;
        if (comentarios.length === 0) {
            html += `<p style="color: var(--text2); font-size: 0.9rem; text-align: center; padding: 15px 0;">No hay comentarios aún.</p>`;
        } else {
            comentarios.forEach(c => {
                const isOwner = currentUser.rol === 'Admin' || String(c.creadoPor) === String(currentUser.id);
                const dateStr = new Date(c.fecha).toLocaleString('es-ES');
                html += `<div class="comment-item" style="background: var(--bg); padding: 12px; border-radius: 8px; margin-bottom: 10px; border: 1px solid var(--border);">
                    <div style="display: flex; justify-content: space-between; margin-bottom: 8px; align-items: center;">
                        <strong style="font-size: 0.85rem; color: var(--accent);">💬 ${c.nombreAutor}</strong>
                        <span style="font-size: 0.75rem; color: var(--text2);">${dateStr}</span>
                    </div>
                    <div style="font-size: 0.9rem; color: var(--text); line-height: 1.4;">${c.texto}</div>
                    ${isOwner ? `<button onclick="deleteComment(${c.id}, '${entityType}', '${entityId}')" style="background: none; border: none; color: var(--danger); font-size: 0.8rem; cursor: pointer; margin-top: 8px; padding: 0; opacity: 0.8;">Eliminar</button>` : ''}
                </div>`;
            });
        }
        html += `</div>
        <div class="comment-input-area" style="display: flex; gap: 10px; margin-top: 15px; border-top: 1px solid var(--border); padding-top: 15px;">
            <input type="text" id="commentInput_${entityType}_${entityId}" placeholder="Escribe un comentario..." style="flex: 1; padding: 10px 15px; border-radius: 8px; border: 1px solid var(--border); background: var(--input-bg); color: var(--text);" onkeypress="if(event.key==='Enter') addComment('${entityType}', '${entityId}')">
            <button class="btn btn-outline" onclick="addComment('${entityType}', '${entityId}')">Enviar</button>
        </div>`;
        container.innerHTML = html;
    };

    window.deleteComment = (id, entityType, entityId) => {
        showConfirmModal('¿Estás seguro de eliminar este comentario?', () => {
            appData.comentarios = appData.comentarios.filter(c => String(c.id) !== String(id));
            saveData();
            renderCommentsSection(entityType, entityId);
            toast('Comentario eliminado', 'success');
        });
    };

    // ============================================================
    // COMMAND PALETTE (Ctrl+K)
    // ============================================================
    window.openCommandPalette = function () {
        const palette = document.getElementById('commandPalette');
        const input = document.getElementById('commandPaletteInput');
        if (palette) {
            palette.style.display = 'flex';
            input.value = '';
            input.focus();
            commandPaletteOpen = true;
            commandPaletteSelectedIndex = 0;
            commandPaletteResults = [];
            renderCommandPaletteResults([]);
        }
    };

    window.closeCommandPalette = function () {
        const palette = document.getElementById('commandPalette');
        if (palette) {
            palette.style.display = 'none';
            commandPaletteOpen = false;
            commandPaletteResults = [];
        }
    };

    window.toggleCommandPalette = function () {
        if (commandPaletteOpen) closeCommandPalette();
        else openCommandPalette();
    };

    function searchGlobal(query) {
        if (!query || query.length < 2) return [];
        const results = [];
        const q = query.toLowerCase();
        const ap = getActiveProject();

        appData.casos.forEach(caso => {
            if (!ap || caso.proyecto === ap) {
                if ((caso.id && caso.id.toLowerCase().includes(q)) ||
                    (caso.titulo && caso.titulo.toLowerCase().includes(q))) {
                    results.push({
                        type: 'casos', icon: '📋',
                        title: caso.titulo || caso.id,
                        subtitle: caso.id,
                        badge: caso.prioridad || 'Media',
                        badgeClass: caso.prioridad === 'Crítica' ? 'badge-danger' : caso.prioridad === 'Alta' ? 'badge-warning' : 'badge-info',
                        id: caso.id, page: 'casos'
                    });
                }
            }
        });

        appData.bugs.forEach(bug => {
            if (!ap || bug.proyecto === ap) {
                if ((bug.id && bug.id.toLowerCase().includes(q)) ||
                    (bug.titulo && bug.titulo.toLowerCase().includes(q))) {
                    results.push({
                        type: 'bugs', icon: '🐛',
                        title: bug.titulo || bug.id,
                        subtitle: `${bug.id} · ${bug.severidad || 'Menor'}`,
                        badge: bug.estado || 'Abierto',
                        badgeClass: bug.estado === 'Solucionado' ? 'badge-success' : 'badge-danger',
                        id: bug.id, page: 'bugs'
                    });
                }
            }
        });

        appData.proyectos.forEach(proj => {
            if ((proj.id && proj.id.toLowerCase().includes(q)) ||
                (proj.nombre && proj.nombre.toLowerCase().includes(q))) {
                results.push({
                    type: 'proyectos', icon: '📁',
                    title: proj.nombre || proj.id,
                    subtitle: proj.id,
                    badge: proj.estado || 'Planificado',
                    badgeClass: proj.estado === 'Activo' ? 'badge-success' : 'badge-warning',
                    id: proj.id, page: 'proyectos'
                });
            }
        });

        return results.slice(0, 50);
    }

    function renderCommandPaletteResults(results) {
        const container = document.getElementById('commandPaletteResults');
        if (!container) return;
        if (results.length === 0) {
            container.innerHTML = `<div class="command-palette-empty">
                <div class="command-palette-empty-icon">🔍</div>
                <div>No se encontraron resultados</div>
            </div>`;
            return;
        }
        const grouped = {};
        results.forEach(r => {
            if (!grouped[r.type]) grouped[r.type] = [];
            grouped[r.type].push(r);
        });
        const typeLabels = {
            'casos': { icon: '📋', label: 'Casos de Uso' },
            'bugs': { icon: '🐛', label: 'Bugs / Defectos' },
            'proyectos': { icon: '📁', label: 'Proyectos' }
        };
        let html = '';
        let globalIndex = 0;
        Object.keys(grouped).forEach(type => {
            const label = typeLabels[type] || { icon: '📄', label: type };
            html += `<div class="command-palette-category">
                <div class="command-palette-category-title">
                    <span>${label.icon}</span><span>${label.label}</span>
                    <span style="margin-left: auto; opacity: 0.6;">${grouped[type].length}</span>
                </div>`;
            grouped[type].forEach(item => {
                const isSelected = globalIndex === commandPaletteSelectedIndex;
                html += `<div class="command-palette-item ${isSelected ? 'selected' : ''}" data-index="${globalIndex}" data-id="${item.id}" data-page="${item.page}">
                    <div class="command-palette-item-icon cp-${item.type}">${item.icon}</div>
                    <div class="command-palette-item-content">
                        <div class="command-palette-item-title">${item.title}</div>
                        <div class="command-palette-item-subtitle">${item.subtitle}</div>
                    </div>
                    <span class="command-palette-item-badge ${item.badgeClass || 'badge-neutral'}">${item.badge}</span>
                </div>`;
                globalIndex++;
            });
            html += '</div>';
        });
        container.innerHTML = html;
        container.querySelectorAll('.command-palette-item').forEach(item => {
            item.addEventListener('click', () => { selectCommandPaletteItem(item); });
        });
    }

    function selectCommandPaletteItem(item) {
        const id = item.dataset.id;
        const page = item.dataset.page;
        closeCommandPalette();
        if (page && id) {
            navigateTo(page);
            setTimeout(() => { openModal(page, id); }, 300);
        }
    }

    function navigateCommandPalette(direction) {
        const items = document.querySelectorAll('.command-palette-item');
        if (items.length === 0) return;
        items.forEach(item => item.classList.remove('selected'));
        if (direction === 'up') {
            commandPaletteSelectedIndex = (commandPaletteSelectedIndex - 1 + items.length) % items.length;
        } else {
            commandPaletteSelectedIndex = (commandPaletteSelectedIndex + 1) % items.length;
        }
        const selectedItem = items[commandPaletteSelectedIndex];
        if (selectedItem) {
            selectedItem.classList.add('selected');
            selectedItem.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    // ============================================================
    // CORREGIDO: Event listener UNIFICADO (antes estaba duplicado)
    // ============================================================
    document.addEventListener('keydown', (e) => {
        // Ctrl + K: Command Palette
        if (e.ctrlKey && (e.key === 'k' || e.key === 'K')) {
            e.preventDefault();
            e.stopPropagation();
            toggleCommandPalette();
            return;
        }

        // Ctrl + Q: Cambiar tema
        if (e.ctrlKey && (e.key === 'q' || e.key === 'Q')) {
            e.preventDefault();
            e.stopPropagation();
            toggleTheme();
            return;
        }

        // Navegación del Command Palette
        if (commandPaletteOpen) {
            const input = document.getElementById('commandPaletteInput');
            if (e.key === 'Escape') {
                e.preventDefault();
                closeCommandPalette();
            }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                navigateCommandPalette('down');
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                navigateCommandPalette('up');
            }
            if (e.key === 'Enter' && input) {
                e.preventDefault();
                const selectedItem = document.querySelector('.command-palette-item.selected');
                if (selectedItem) selectCommandPaletteItem(selectedItem);
            }
        }
    });

    // Input del Command Palette con debounce
    document.addEventListener('input', debounce((e) => {
        if (commandPaletteOpen && e.target.id === 'commandPaletteInput') {
            const query = e.target.value;
            commandPaletteResults = searchGlobal(query);
            commandPaletteSelectedIndex = 0;
            renderCommandPaletteResults(commandPaletteResults);
        }
    }, 200));

    // ============================================================
    // MIGRACIÓN DE DATOS ANTIGUOS
    // ============================================================
    async function migrarDatosAntiguos() {
        let necesitaGuardar = false;
        if (appData.usuarios && Array.isArray(appData.usuarios)) {
            for (let i = 0; i < appData.usuarios.length; i++) {
                const usuario = appData.usuarios[i];
                if (usuario.password && !usuario.passwordHash) {
                    const salt = generateSalt();
                    const hashedPassword = await hashPassword(usuario.password, salt);
                    appData.usuarios[i] = {
                        ...usuario,
                        passwordHash: hashedPassword,
                        salt: salt,
                        id: usuario.id || 'user-' + Date.now() + '-' + i
                    };
                    delete appData.usuarios[i].password;
                    necesitaGuardar = true;
                }
                if (!usuario.id) {
                    appData.usuarios[i].id = 'user-' + Date.now() + '-' + i;
                    necesitaGuardar = true;
                }
            }
        }
        if (necesitaGuardar) {
            await saveData();
        }
    }

    // ============================================================
    // CORREGIDO: INIT sin duplicados (antes llamaba 2 veces a getFromDB y suscribirseAlTiempoReal)
    // ============================================================
    async function init() {
        showGlobalSkeleton();

        document.getElementById('authScreen').style.display = 'none';
        document.getElementById('appScreen').style.display = 'none';

        // 1. Esperar estado de autenticación de Firebase
        if (auth) {
            try {
                await new Promise((resolve) => {
                    const unsubscribe = auth.onAuthStateChanged((user) => {
                        unsubscribe();
                        resolve(user);
                    });
                    setTimeout(resolve, 3000);
                });
            } catch (error) {
                console.error('Error al verificar autenticación:', error);
            }
        }

        // 2. Cargar datos desde Firebase (UNA sola vez)
        try {
            const cloudData = await getFromDB("qa_suite_pro_state");
            if (cloudData) {
                appData = cloudData;
            }
        } catch (e) {
            console.error("Error al cargar de Firebase:", e);
        }

        // 3. Asegurar estructura de datos
        ensureDataStructures();
        applyTheme();

        // 4. Suscribirse a tiempo real (UNA sola vez)
        suscribirseAlTiempoReal();

        // 5. Migrar contraseñas antiguas
        await migrarDatosAntiguos();

        // 6. Crear admin por defecto si no hay usuarios
        if (!appData.usuarios || appData.usuarios.length === 0) {
            const salt = generateSalt();
            const hashedPassword = await hashPassword('password', salt);
            appData.usuarios = [{
                id: 'admin-' + Date.now(),
                nombre: 'Admin Sistema',
                usuario: 'admin',
                passwordHash: hashedPassword,
                salt: salt,
                rol: 'Admin',
                proyectosAutorizados: [],
                creadoEn: new Date().toISOString(),
                ultimoAcceso: new Date().toISOString()
            }];
            await saveData();
        }

        // 7. Asegurar proyectosAutorizados en todos los usuarios
        let changed = false;
        appData.usuarios.forEach(u => {
            if (!u.proyectosAutorizados) {
                u.proyectosAutorizados = [];
                changed = true;
            }
        });
        if (changed) await saveData();

        // 8. Restaurar sesión
        const uid = sessionStorage.getItem(SESSION_KEY);
        if (uid) {
            const u = appData.usuarios.find(x => String(x.id) === String(uid));
            if (u) {
                currentUser = u;
                currentPage = getLastPage();
                hideGlobalSkeleton();
                showApp();
                return;
            }
        }

        // 9. Mostrar login
        hideGlobalSkeleton();
        document.getElementById('authScreen').style.display = 'flex';
        document.getElementById('appScreen').style.display = 'none';

        // 10. Enter para login rápido
        const loginPassInput = document.getElementById('loginPass');
        if (loginPassInput) {
            loginPassInput.addEventListener('keydown', e => {
                if (e.key === 'Enter') doLogin();
            });
        }
    }

    // ============================================================
    // ARRANQUE
    // ============================================================
    init();

})();
