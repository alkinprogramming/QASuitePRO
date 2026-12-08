<!DOCTYPE html>
<html lang="es">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Quality Assurance - Suite de Gestión QA PRO</title>
        <link rel="stylesheet" href="style.css">
        <link rel="preconnect" href="https://fonts.googleapis.com">
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
    </head>
    <body>
        <!-- ============ PANTALLA DE AUTENTICACIÓN ============ -->
        <div id="authScreen" class="auth-container">
            <div class="auth-card">
                <div class="auth-header">
                    <div class="auth-logo">🛡️</div>
                    <h1 class="auth-title">QA Suite PRO</h1>
                    <p class="auth-subtitle">Gestión integral de calidad</p>
                </div>

                <!-- Formulario de Login -->
                <div id="loginForm">
                    <div class="form-group">
                        <label for="loginUser">Usuario</label>
                        <input type="text" id="loginUser" placeholder="Usuario" autocomplete="username">
                    </div>
                    <div class="form-group">
                        <label for="loginPass">Contraseña</label>
                        <input type="password" id="loginPass" placeholder="Contraseña" autocomplete="current-password">
                    </div>
                    <button class="btn btn-accent" onclick="doLogin()">Iniciar sesión</button>
                    <div class="auth-toggle">
                        ¿Nuevo usuario? <b onclick="showRegister()">Crear cuenta</b>
                    </div>
                </div>

                <!-- Formulario de Registro -->
                <div id="registerForm" style="display:none;">
                    <div class="form-group">
                        <label for="regName">Nombre completo</label>
                        <input type="text" id="regName" placeholder="Nombre completo">
                    </div>
                    <div class="form-group">
                        <label for="regUser">Usuario</label>
                        <input type="text" id="regUser" placeholder="Usuario">
                    </div>
                    <div class="form-group">
                        <label for="regPass">Contraseña</label>
                        <input type="password" id="regPass" placeholder="Contraseña" autocomplete="new-password">
                    </div>
                    <div class="form-group">
                        <label for="regPass2">Confirmar contraseña</label>
                        <input type="password" id="regPass2" placeholder="Confirmar contraseña" autocomplete="new-password">
                    </div>
                    <p class="auth-note">
                        ℹ️ Tu cuenta se creará con rol de <strong>Consultor</strong>.
                        Un administrador deberá confirmar tu rol y asignar tus proyectos.
                    </p>
                    <button class="btn btn-accent" onclick="doRegister()">Registrarse</button>
                    <div class="auth-toggle">
                        ¿Ya tienes cuenta? <b onclick="showLogin()">Iniciar sesión</b>
                    </div>
                </div>
            </div>
        </div>

        <!-- ============ PANTALLA DE APLICACIÓN ============ -->
        <div id="appScreen" style="display:none;">
            <!-- Sidebar (construido dinámicamente por JS) -->
            <nav class="sidebar" id="sidebar" aria-label="Menú principal"></nav>

            <!-- Contenido principal -->
            <div class="main-wrapper">
                <!-- Header -->
                <header class="header">
                    <div class="header-left">
                        <button class="burger" onclick="toggleSidebar()" aria-label="Alternar menú">☰</button>
                        <div class="project-selector">
                            <span>📌</span>
                            <select id="activeProjectSelect" onchange="onProjectChange()" aria-label="Seleccionar proyecto">
                                <option value="">-- Selecciona un Proyecto --</option>
                            </select>
                        </div>
                        <div id="pageTitleDisplay">
                            <span id="pageTitleIcon">📊</span>
                            <span id="pageTitleText">Dashboard</span>
                        </div>
                    </div>
                    <div class="header-right">
                        <button class="icon-btn" onclick="toggleNotifications()" aria-label="Notificaciones">
                            🔔
                            <span class="notification-badge" id="notifBadge">0</span>
                        </button>
                        <button class="theme-toggle" onclick="toggleTheme()" aria-label="Cambiar tema">
                            <span id="themeIcon">🌓</span>
                        </button>
                        <div class="user-dropdown-container">
                            <button class="user-trigger" onclick="toggleUserMenu()" aria-label="Menú de usuario">
                                <div class="avatar" id="userAvatar">U</div>
                                <span id="userDisplay">Usuario</span>
                                <span>▼</span>
                            </button>
                            <div class="dropdown-menu" id="userMenu">
                                <a href="#" onclick="openProfile(); return false;">👤 Mi Perfil</a>
                                <a href="#" id="menuAjustes" onclick="navigateTo('ajustes'); return false;">⚙️ Ajustes</a>
                                <a href="#" onclick="navigateTo('manual'); return false;">📖 Manual de Usuario</a>
                                <div class="divider"></div>
                                <a href="#" class="danger" onclick="handleLogout(); return false;">🚪 Cerrar Sesión</a>
                            </div>
                        </div>
                    </div>
                </header>

                <!-- Área de contenido -->
                <main class="content" id="contentArea" aria-live="polite"></main>
            </div>
        </div>

        <!-- ============ PANEL DE NOTIFICACIONES ============ -->
        <div class="notifications-panel" id="notificationsPanel" role="region" aria-label="Notificaciones"></div>

        <!-- ============ CONTENEDOR DE MODALES ============ -->
        <div id="modalContainer"></div>

        <!-- ============ CONTENEDOR DE TOASTS ============ -->
        <div id="toastContainer" aria-live="assertive"></div>

        <!-- ============ COMMAND PALETTE ============ -->
        <div id="commandPalette" class="command-palette-overlay" style="display:none;">
            <div class="command-palette" role="dialog" aria-label="Buscador global">
                <div class="command-palette-header">
                    <span class="command-palette-icon">🔍</span>
                    <input type="text" class="command-palette-input" id="commandPaletteInput"
                        placeholder="Buscar en todo el sistema..." aria-label="Buscar">
                    <span class="command-palette-shortcut">ESC</span>
                </div>
                <div class="command-palette-results" id="commandPaletteResults"></div>
                <div class="command-palette-footer">
                    <div class="command-palette-footer-item"><kbd>↑</kbd><kbd>↓</kbd> Navegar</div>
                    <div class="command-palette-footer-item"><kbd>↵</kbd> Seleccionar</div>
                    <div class="command-palette-footer-item"><kbd>ESC</kbd> Cerrar</div>
                </div>
            </div>
        </div>

        <!-- ============ SCRIPTS EXTERNOS ============ -->
        <!-- Firebase (compat para API clásica) -->
        <script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js"></script>
        <script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-database-compat.js"></script>
        <script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-auth-compat.js"></script>

        <!-- DOMPurify para sanitización XSS -->
        <script src="https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.0.6/purify.min.js"></script>

        <!-- PDF.js para extracción de texto de PDFs -->
        <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
        <script>
            if (typeof pdfjsLib !== 'undefined') {
                pdfjsLib.GlobalWorkerOptions.workerSrc =
                    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
            }
        </script>

        <!-- SheetJS para exportación a Excel -->
        <script src="https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js"></script>

        <!-- Aplicación principal --> 
        <script src="app.js"></script>
    </body>
</html>
