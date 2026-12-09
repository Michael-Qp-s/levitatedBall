# electron-builder 会自动包含 build/installer.nsh

# 安装完成后重建快捷方式。
# 部分 Windows 环境下默认生成的桌面快捷方式会丢失目标（属性中“目标”为空），
# 表现为图标空白、双击无反应；这里用确定的 exe 路径重新创建一次。
!macro customInstall
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    ${if} $newDesktopLink != ""
      Delete "$newDesktopLink"
      CreateShortCut "$newDesktopLink" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "${APP_DESCRIPTION}"
    ${endIf}
  !endif

  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${if} $newStartMenuLink != ""
    ${andIf} ${FileExists} "$newStartMenuLink"
      Delete "$newStartMenuLink"
      CreateShortCut "$newStartMenuLink" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 "" "" "${APP_DESCRIPTION}"
    ${endIf}
  !endif
!macroend
