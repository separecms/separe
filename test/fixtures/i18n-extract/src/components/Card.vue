<template>
  <!-- {{ $t('html.comment') }} -->
  <button :aria-label="$t('vue.label', { name: user })">{{ t('vue.text', {}, "Hello") }}</button>
</template>
<script setup lang="ts">
// t('vue.comment')
const x = t('vue.script')
</script>
